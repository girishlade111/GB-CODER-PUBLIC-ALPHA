/**
 * Cross-Language Schema Desk (#127).
 *
 * Converts local JSON Schema documents (draft-07 / 2020-12 subset) to
 * TypeScript interfaces and Python typed dataclasses without executing input
 * and without fetching remote `$ref` URLs. Explicitly flags lossy conversions,
 * circular references, unresolved local references, and unsupported keywords.
 */

export const MAX_SCHEMA_BYTES = 512 * 1024;
const MAX_SCHEMA_DEPTH = 12;

export interface SchemaMappingConfig {
  integerTsType: 'number' | 'bigint';
  unknownTsType: 'unknown' | 'any';
  pythonOptionalStyle: 'Optional' | 'UnionNone';
}

export const DEFAULT_SCHEMA_MAPPINGS: SchemaMappingConfig = {
  integerTsType: 'number',
  unknownTsType: 'unknown',
  pythonOptionalStyle: 'Optional',
};

export interface SchemaConversionWarning {
  field: string;
  kind: 'lossy' | 'unsupported' | 'circular-ref' | 'unresolved-ref';
  message: string;
}

export interface SchemaConvertResult {
  ok: boolean;
  typescript?: string;
  python?: string;
  rootName?: string;
  warnings: SchemaConversionWarning[];
  error?: string;
}

type JsonSchema = Record<string, unknown>;

const PYTHON_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
  'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'try', 'while', 'with', 'yield', 'match', 'case', 'type',
]);

function toPascalCase(raw: string): string {
  const parts = (raw || 'RootModel').replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const out = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  if (!out) return 'RootModel';
  return /^[A-Za-z_]/.test(out) ? out : `Model${out}`;
}

function toSafePythonField(raw: string): { name: string; renamed: boolean } {
  let clean = (raw || 'field').replace(/[^A-Za-z0-9_]/g, '_');
  if (!clean) clean = 'field';
  if (/^\d/.test(clean)) clean = `field_${clean}`;
  if (PYTHON_KEYWORDS.has(clean)) clean = `${clean}_`;
  return { name: clean, renamed: clean !== raw };
}

function formatPythonLiteral(val: unknown): string {
  if (val === null) return 'None';
  if (typeof val === 'boolean') return val ? 'True' : 'False';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'None';
  if (typeof val === 'string') return JSON.stringify(val);
  return 'Any';
}

function resolveLocalRef(root: JsonSchema, ref: string): JsonSchema | null {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) return null;
  const segments = ref.slice(2).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = root;
  for (const seg of segments) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return null;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as JsonSchema) : null;
}

export function convertJsonSchema(
  schemaText: string,
  config: SchemaMappingConfig = DEFAULT_SCHEMA_MAPPINGS,
  preferredRootName?: string,
): SchemaConvertResult {
  if (!schemaText || !schemaText.trim()) {
    return { ok: false, warnings: [], error: 'Schema input is empty.' };
  }
  if (schemaText.length > MAX_SCHEMA_BYTES) {
    return { ok: false, warnings: [], error: `Schema exceeds ${MAX_SCHEMA_BYTES} byte limit.` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaText);
  } catch (err) {
    return { ok: false, warnings: [], error: `Invalid JSON Schema: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, warnings: [], error: 'Root schema must be a JSON object.' };
  }

  const root = parsed as JsonSchema;
  const rootName = toPascalCase(preferredRootName || (typeof root.title === 'string' ? root.title : 'RootSchema'));
  const warnings: SchemaConversionWarning[] = [];
  const tsDecls: string[] = [];
  const pyDecls: string[] = [];
  const activeRefs = new Set<string>(['#']);
  const refMemo = new Map<string, { ts: string; py: string }>();
  const usedNames = new Set<string>();

  const claimUniqueName = (base: string): string => {
    const clean = toPascalCase(base);
    if (!usedNames.has(clean)) {
      usedNames.add(clean);
      return clean;
    }
    let idx = 2;
    while (usedNames.has(`${clean}${idx}`)) idx += 1;
    const unique = `${clean}${idx}`;
    usedNames.add(unique);
    return unique;
  };

  const wrapNullable = (pair: { ts: string; py: string }, shouldNull: boolean): { ts: string; py: string } => {
    if (!shouldNull) return pair;
    const ts = /\bnull\b/.test(pair.ts) ? pair.ts : `${pair.ts} | null`;
    const py =
      pair.py.includes('None')
        ? pair.py
        : config.pythonOptionalStyle === 'Optional'
          ? `Optional[${pair.py}]`
          : `${pair.py} | None`;
    return { ts, py };
  };

  const checkLossyKeywords = (node: JsonSchema, fieldPath: string) => {
    if (typeof node.format === 'string') {
      warnings.push({
        field: fieldPath,
        kind: 'lossy',
        message: `JSON Schema format "${node.format}" maps to plain string in target types (runtime validation not preserved).`,
      });
    }
    if (
      node.minimum !== undefined ||
      node.maximum !== undefined ||
      node.exclusiveMinimum !== undefined ||
      node.exclusiveMaximum !== undefined ||
      node.minLength !== undefined ||
      node.maxLength !== undefined ||
      node.pattern !== undefined
    ) {
      warnings.push({
        field: fieldPath,
        kind: 'lossy',
        message: 'Constraint keywords (min/max/length/pattern) are not enforced by static TypeScript/Python type annotations.',
      });
    }
    if (node.additionalProperties !== undefined && node.additionalProperties !== true && node.additionalProperties !== false) {
      warnings.push({
        field: fieldPath,
        kind: 'unsupported',
        message: 'Schema-valued additionalProperties mapped generically; verify dynamic keys manually.',
      });
    }
    if (Array.isArray(node.allOf)) {
      warnings.push({
        field: fieldPath,
        kind: 'unsupported',
        message: 'allOf composition is approximated and should be reviewed manually.',
      });
    }
  };

  const renderType = (
    node: JsonSchema,
    suggestedName: string,
    fieldPath: string,
    depth: number,
  ): { ts: string; py: string } => {
    if (depth > MAX_SCHEMA_DEPTH) {
      warnings.push({ field: fieldPath, kind: 'unsupported', message: `Max nesting depth (${MAX_SCHEMA_DEPTH}) exceeded.` });
      return { ts: config.unknownTsType, py: 'Any' };
    }

    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) {
        warnings.push({ field: fieldPath, kind: 'unresolved-ref', message: `Remote/external $ref "${ref}" is never fetched automatically.` });
        return { ts: config.unknownTsType, py: 'Any' };
      }
      if (ref === '#') {
        warnings.push({ field: fieldPath, kind: 'circular-ref', message: 'Circular $ref "#" detected.' });
        return { ts: rootName, py: rootName };
      }
      if (refMemo.has(ref)) {
        return refMemo.get(ref)!;
      }
      if (activeRefs.has(ref)) {
        warnings.push({ field: fieldPath, kind: 'circular-ref', message: `Circular $ref "${ref}" detected.` });
        const refName = toPascalCase(ref.split('/').pop() || 'RecursiveRef');
        return { ts: refName, py: refName };
      }
      const target = resolveLocalRef(root, ref);
      if (!target) {
        warnings.push({ field: fieldPath, kind: 'unresolved-ref', message: `Unresolved local $ref "${ref}".` });
        return { ts: config.unknownTsType, py: 'Any' };
      }
      activeRefs.add(ref);
      const refName = toPascalCase(ref.split('/').pop() || suggestedName);
      const res = renderType(target, refName, `${fieldPath}(${ref})`, depth + 1);
      activeRefs.delete(ref);
      refMemo.set(ref, res);
      return res;
    }

    checkLossyKeywords(node, fieldPath);

    const rawType = node.type;
    const isNullable = node.nullable === true || (Array.isArray(rawType) && rawType.includes('null'));

    // Handle enum (preserve nullability and emit valid Python Literal values)
    if (Array.isArray(node.enum)) {
      const tsVals = node.enum.map((v) => JSON.stringify(v));
      const pyVals = node.enum.map(formatPythonLiteral);
      const hasComplex = node.enum.some((v) => v !== null && typeof v === 'object');
      if (hasComplex) {
        warnings.push({
          field: fieldPath,
          kind: 'unsupported',
          message: 'Object/array enum values cannot be represented as Python Literal[]; mapped to Any.',
        });
      }
      const tsEnum = tsVals.join(' | ') || config.unknownTsType;
      const pyEnum = hasComplex ? 'Any' : `Literal[${pyVals.join(', ')}]`;
      return wrapNullable({ ts: tsEnum, py: pyEnum }, isNullable);
    }

    // Handle union keywords
    const unionList = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : null;
    if (unionList) {
      const mapped = unionList
        .filter((u): u is JsonSchema => Boolean(u && typeof u === 'object'))
        .map((u, i) => renderType(u, `${suggestedName}Option${i + 1}`, `${fieldPath}[${i}]`, depth + 1));
      const pair = {
        ts: mapped.map((m) => m.ts).join(' | ') || config.unknownTsType,
        py: mapped.length > 0 ? `Union[${mapped.map((m) => m.py).join(', ')}]` : 'Any',
      };
      return wrapNullable(pair, isNullable);
    }

    const primaryType = Array.isArray(rawType)
      ? rawType.find((t) => t !== 'null')
      : rawType;

    let ts: string = config.unknownTsType;
    let py: string = 'Any';

    if (primaryType === 'string') {
      ts = 'string';
      py = 'str';
    } else if (primaryType === 'number') {
      ts = 'number';
      py = 'float';
    } else if (primaryType === 'integer') {
      ts = config.integerTsType;
      py = 'int';
      if (config.integerTsType === 'number') {
        warnings.push({
          field: fieldPath,
          kind: 'lossy',
          message: 'JSON Schema "integer" mapped to TypeScript "number" (precision > 2^53 or float values not distinguished).',
        });
      }
    } else if (primaryType === 'boolean') {
      ts = 'boolean';
      py = 'bool';
    } else if (primaryType === 'null') {
      ts = 'null';
      py = 'None';
    } else if (primaryType === 'array') {
      const items = node.items && typeof node.items === 'object' && !Array.isArray(node.items)
        ? renderType(node.items as JsonSchema, `${suggestedName}Item`, `${fieldPath}[]`, depth + 1)
        : { ts: config.unknownTsType, py: 'Any' };
      ts = `Array<${items.ts}>`;
      py = `list[${items.py}]`;
    } else if (primaryType === 'object' || (node.properties && typeof node.properties === 'object')) {
      const ifaceName = depth === 0 ? (usedNames.add(rootName), rootName) : claimUniqueName(suggestedName);
      const props = (node.properties && typeof node.properties === 'object' ? node.properties : {}) as Record<string, JsonSchema>;
      const required = new Set(Array.isArray(node.required) ? node.required.filter((x): x is string => typeof x === 'string') : []);

      const tsLines: string[] = [];
      const pyReqLines: string[] = [];
      const pyOptLines: string[] = [];
      const pyUsedFields = new Set<string>();

      for (const [propKey, propSchema] of Object.entries(props)) {
        const isReq = required.has(propKey);
        const child = renderType(propSchema || {}, `${ifaceName}${toPascalCase(propKey)}`, `${fieldPath}.${propKey}`, depth + 1);
        const safeTsKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(propKey) ? propKey : JSON.stringify(propKey);
        tsLines.push(`  ${safeTsKey}${isReq ? '' : '?'}: ${child.ts};`);

        const pyInfo = toSafePythonField(propKey);
        let pyKey = pyInfo.name;
        if (pyUsedFields.has(pyKey)) {
          let n = 2;
          while (pyUsedFields.has(`${pyKey}_${n}`)) n += 1;
          pyKey = `${pyKey}_${n}`;
        }
        pyUsedFields.add(pyKey);
        if (pyKey !== propKey) {
          warnings.push({
            field: `${fieldPath}.${propKey}`,
            kind: 'lossy',
            message: `Python field renamed from "${propKey}" to "${pyKey}" to keep generated dataclass valid.`,
          });
        }

        if (isReq) {
          pyReqLines.push(`    ${pyKey}: ${child.py}`);
        } else {
          const optType =
            child.py.includes('None')
              ? child.py
              : config.pythonOptionalStyle === 'Optional'
                ? `Optional[${child.py}]`
                : `${child.py} | None`;
          pyOptLines.push(`    ${pyKey}: ${optType} = None`);
        }
      }

      if (node.additionalProperties === true || (node.additionalProperties && typeof node.additionalProperties === 'object')) {
        tsLines.push(`  [key: string]: ${config.unknownTsType};`);
      }

      tsDecls.push(`export interface ${ifaceName} {\n${tsLines.join('\n')}\n}`);
      const pyBody = [...pyReqLines, ...pyOptLines];
      pyDecls.push(`@dataclass\nclass ${ifaceName}:\n${pyBody.length > 0 ? pyBody.join('\n') : '    pass'}`);
      ts = ifaceName;
      py = ifaceName;
    }

    if (isNullable && primaryType !== 'null') {
      return wrapNullable({ ts, py }, true);
    }
    return { ts, py };
  };

  renderType(root, rootName, '$', 0);

  const typescript = [
    '// Generated locally by GB Coder Cross-Language Schema Desk (#127)',
    '',
    ...tsDecls,
    '',
  ].join('\n');

  const python = [
    '# Generated locally by GB Coder Cross-Language Schema Desk (#127)',
    'from __future__ import annotations',
    'from dataclasses import dataclass',
    'from typing import Any, Literal, Optional, Union',
    '',
    ...pyDecls,
    '',
  ].join('\n');

  return { ok: true, typescript, python, rootName, warnings };
}

export function generateSampleJsonFromSchema(schemaText: string): { ok: boolean; json?: string; note?: string; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(schemaText);
  } catch (err) {
    return { ok: false, error: `Invalid JSON Schema: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Root schema must be a JSON object.' };
  }
  const root = parsed as JsonSchema;
  const active = new Set<string>();
  const build = (node: JsonSchema, depth: number): unknown => {
    if (depth > 8) return null;
    if (typeof node.$ref === 'string') {
      if (!node.$ref.startsWith('#/') || active.has(node.$ref)) return null;
      const target = resolveLocalRef(root, node.$ref);
      if (!target) return null;
      active.add(node.$ref);
      const val = build(target, depth + 1);
      active.delete(node.$ref);
      return val;
    }
    if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0];
    if (Array.isArray(node.anyOf) && node.anyOf[0] && typeof node.anyOf[0] === 'object') {
      return build(node.anyOf[0] as JsonSchema, depth + 1);
    }
    if (Array.isArray(node.oneOf) && node.oneOf[0] && typeof node.oneOf[0] === 'object') {
      return build(node.oneOf[0] as JsonSchema, depth + 1);
    }
    const t = Array.isArray(node.type) ? node.type.find((x) => x !== 'null') ?? 'null' : node.type;
    if (t === 'string') return node.format === 'email' ? 'example@domain.invalid' : 'sample_text';
    if (t === 'integer') return typeof node.minimum === 'number' ? Math.ceil(node.minimum) : 0;
    if (t === 'number') return typeof node.minimum === 'number' ? node.minimum : 0.5;
    if (t === 'boolean') return false;
    if (t === 'null') return null;
    if (t === 'array') {
      return node.items && typeof node.items === 'object' && !Array.isArray(node.items)
        ? [build(node.items as JsonSchema, depth + 1)]
        : [];
    }
    if (t === 'object' || (node.properties && typeof node.properties === 'object')) {
      const obj: Record<string, unknown> = {};
      const props = (node.properties && typeof node.properties === 'object' ? node.properties : {}) as Record<string, JsonSchema>;
      for (const [k, v] of Object.entries(props)) {
        obj[k] = build(v || {}, depth + 1);
      }
      return obj;
    }
    return null;
  };
  return {
    ok: true,
    json: JSON.stringify(build(root, 0), null, 2),
    note: 'Generated example data only (synthetic values; does not validate full JSON Schema constraints).',
  };
}

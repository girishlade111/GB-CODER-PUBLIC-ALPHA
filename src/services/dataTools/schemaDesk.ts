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

function toPascalCase(raw: string): string {
  const parts = (raw || 'RootModel').replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/);
  const out = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');
  return /^[A-Za-z_]/.test(out) ? out : `Model${out}`;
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

  const checkLossyKeywords = (node: JsonSchema, fieldPath: string) => {
    if (typeof node.format === 'string') {
      warnings.push({
        field: fieldPath,
        kind: 'lossy',
        message: `JSON Schema format "${node.format}" maps to plain string in target types (runtime validation not preserved).`,
      });
    }
    if (node.minimum !== undefined || node.maximum !== undefined || node.minLength !== undefined || node.maxLength !== undefined || node.pattern !== undefined) {
      warnings.push({
        field: fieldPath,
        kind: 'lossy',
        message: `Constraint keywords (min/max/length/pattern) are not enforced by static TypeScript/Python type annotations.`,
      });
    }
    if (node.additionalProperties !== undefined && node.additionalProperties !== true && node.additionalProperties !== false) {
      warnings.push({
        field: fieldPath,
        kind: 'unsupported',
        message: `Schema-valued additionalProperties mapped generically; verify dynamic keys manually.`,
      });
    }
    if (Array.isArray(node.allOf)) {
      warnings.push({
        field: fieldPath,
        kind: 'unsupported',
        message: `allOf composition is approximated and should be reviewed manually.`,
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
      if (/^https?:/i.test(ref)) {
        warnings.push({ field: fieldPath, kind: 'unresolved-ref', message: `Remote $ref "${ref}" is never fetched automatically.` });
        return { ts: config.unknownTsType, py: 'Any' };
      }
      if (activeRefs.has(ref)) {
        warnings.push({ field: fieldPath, kind: 'circular-ref', message: `Circular $ref "${ref}" detected.` });
        const refName = toPascalCase(ref.split('/').pop() || 'RecursiveRef');
        return { ts: refName, py: `"${refName}"` };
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
      return res;
    }

    checkLossyKeywords(node, fieldPath);

    // Handle enum
    if (Array.isArray(node.enum)) {
      const tsEnum = node.enum.map((v) => JSON.stringify(v)).join(' | ') || config.unknownTsType;
      const pyEnum = `Literal[${node.enum.map((v) => JSON.stringify(v)).join(', ')}]`;
      return { ts: tsEnum, py: pyEnum };
    }

    // Handle union keywords
    const unionList = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : null;
    if (unionList) {
      const mapped = unionList
        .filter((u): u is JsonSchema => Boolean(u && typeof u === 'object'))
        .map((u, i) => renderType(u, `${suggestedName}Option${i + 1}`, `${fieldPath}[${i}]`, depth + 1));
      return {
        ts: mapped.map((m) => m.ts).join(' | ') || config.unknownTsType,
        py: `Union[${mapped.map((m) => m.py).join(', ')}]`,
      };
    }

    const rawType = node.type;
    const isNullable = node.nullable === true || (Array.isArray(rawType) && rawType.includes('null'));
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
          message: `JSON Schema "integer" mapped to TypeScript "number" (precision > 2^53 or float values not distinguished).`,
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
      const ifaceName = toPascalCase(suggestedName);
      const props = (node.properties && typeof node.properties === 'object' ? node.properties : {}) as Record<string, JsonSchema>;
      const required = new Set(Array.isArray(node.required) ? node.required.filter((x): x is string => typeof x === 'string') : []);

      const tsLines: string[] = [];
      const pyReqLines: string[] = [];
      const pyOptLines: string[] = [];

      for (const [propKey, propSchema] of Object.entries(props)) {
        const isReq = required.has(propKey);
        const child = renderType(propSchema || {}, `${ifaceName}${toPascalCase(propKey)}`, `${fieldPath}.${propKey}`, depth + 1);
        const safeTsKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(propKey) ? propKey : JSON.stringify(propKey);
        tsLines.push(`  ${safeTsKey}${isReq ? '' : '?'}: ${child.ts};`);
        if (isReq) {
          pyReqLines.push(`    ${propKey}: ${child.py}`);
        } else {
          const optType =
            config.pythonOptionalStyle === 'Optional' ? `Optional[${child.py}]` : `${child.py} | None`;
          pyOptLines.push(`    ${propKey}: ${optType} = None`);
        }
      }

      tsDecls.push(`export interface ${ifaceName} {\n${tsLines.join('\n')}\n}`);
      const pyBody = [...pyReqLines, ...pyOptLines];
      pyDecls.push(`@dataclass\nclass ${ifaceName}:\n${pyBody.length > 0 ? pyBody.join('\n') : '    pass'}`);
      ts = ifaceName;
      py = ifaceName;
    }

    if (isNullable && primaryType !== 'null') {
      ts = `${ts} | null`;
      py = config.pythonOptionalStyle === 'Optional' ? `Optional[${py}]` : `${py} | None`;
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
    'from dataclasses import dataclass',
    'from typing import Any, Literal, Optional, Union',
    '',
    ...pyDecls,
    '',
  ].join('\n');

  return { ok: true, typescript, python, rootName, warnings };
}

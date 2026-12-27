/**
 * API Contract Diff service (#62).
 *
 * Compares two local OpenAPI 3.x / Swagger 2.0 JSON specifications without
 * fetching remote specifications or remote `$ref` URLs. Classifies changes as
 * `breaking`, `non-breaking`, or `uncertain` (when schemas are unresolved or
 * unsupported) and links removed response fields directly to schema line numbers.
 */

export const MAX_OPENAPI_BYTES = 2 * 1024 * 1024;
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

export type ApiDiffSeverity = 'breaking' | 'non-breaking' | 'uncertain';

export interface ApiContractChange {
  id: string;
  severity: ApiDiffSeverity;
  path: string;
  method: string;
  kind:
    | 'endpoint-added'
    | 'endpoint-removed'
    | 'method-added'
    | 'method-removed'
    | 'param-added-required'
    | 'param-added-optional'
    | 'param-removed'
    | 'param-changed'
    | 'response-removed'
    | 'response-added'
    | 'response-field-removed'
    | 'response-field-added'
    | 'response-field-type-changed'
    | 'response-field-required-changed'
    | 'enum-value-removed'
    | 'enum-value-added'
    | 'unresolved-schema';
  message: string;
  fieldName?: string;
  schemaRef?: string;
  sourceSide: 'before' | 'after';
  sourceLine?: number;
}

export interface ApiContractDiffResult {
  ok: boolean;
  changes: ApiContractChange[];
  summary: {
    breaking: number;
    nonBreaking: number;
    uncertain: number;
    total: number;
  };
  paths: string[];
  error?: string;
}

type JsonObj = Record<string, unknown>;

function findApproxLine(rawText: string, needle: string): number {
  if (!rawText || !needle) return 1;
  const idx = rawText.indexOf(needle);
  if (idx < 0) return 1;
  return rawText.slice(0, idx).split('\n').length;
}

function resolveLocalSchema(
  root: JsonObj,
  node: unknown,
  visited = new Set<string>(),
): { schema: JsonObj | null; ref?: string; uncertain?: string } {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return { schema: null, uncertain: 'Schema node is missing or non-object.' };
  }
  const obj = node as JsonObj;
  if (typeof obj.$ref !== 'string') return { schema: obj };
  const ref = obj.$ref;
  if (!ref.startsWith('#/')) {
    return { schema: null, ref, uncertain: `Remote/external $ref "${ref}" is not fetched automatically.` };
  }
  if (visited.has(ref)) {
    return { schema: null, ref, uncertain: `Circular $ref "${ref}" detected.` };
  }
  const nextVisited = new Set(visited);
  nextVisited.add(ref);
  const parts = ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = root;
  for (const part of parts) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
      return { schema: null, ref, uncertain: `Unresolved local $ref "${ref}".` };
    }
    cur = (cur as JsonObj)[part];
  }
  return resolveLocalSchema(root, cur, nextVisited);
}

function extractResponseSchema(spec: JsonObj, responseObj: JsonObj): { node: unknown; ref?: string } {
  // OpenAPI 3.x
  const content = responseObj.content as JsonObj | undefined;
  const appJson = content?.['application/json'] as JsonObj | undefined;
  if (appJson?.schema) {
    const raw = appJson.schema as JsonObj;
    return { node: raw, ref: typeof raw.$ref === 'string' ? raw.$ref : undefined };
  }
  // Swagger 2.0
  if (responseObj.schema) {
    const raw = responseObj.schema as JsonObj;
    return { node: raw, ref: typeof raw.$ref === 'string' ? raw.$ref : undefined };
  }
  return { node: null };
}

function parseSpec(text: string, label: string): { ok: boolean; doc?: JsonObj; error?: string } {
  if (!text || !text.trim()) return { ok: false, error: `${label} specification is empty.` };
  if (text.length > MAX_OPENAPI_BYTES) return { ok: false, error: `${label} exceeds ${MAX_OPENAPI_BYTES} byte limit.` };
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: `${label} must be a JSON object.` };
    }
    const obj = parsed as JsonObj;
    const isOas3 = typeof obj.openapi === 'string' && obj.openapi.startsWith('3.');
    const isSwag2 = obj.swagger === '2.0';
    if (!isOas3 && !isSwag2) {
      return { ok: false, error: `${label}: unsupported specification version (expected OpenAPI 3.x or Swagger 2.0 JSON).` };
    }
    if (!obj.paths || typeof obj.paths !== 'object' || Array.isArray(obj.paths)) {
      return { ok: false, error: `${label}: missing "paths" object.` };
    }
    return { ok: true, doc: obj };
  } catch (err) {
    return { ok: false, error: `${label}: invalid JSON (${err instanceof Error ? err.message : String(err)}).` };
  }
}

export function diffApiContracts(beforeText: string, afterText: string): ApiContractDiffResult {
  const b = parseSpec(beforeText, 'Before');
  if (!b.ok || !b.doc) {
    return { ok: false, changes: [], summary: { breaking: 0, nonBreaking: 0, uncertain: 0, total: 0 }, paths: [], error: b.error };
  }
  const a = parseSpec(afterText, 'After');
  if (!a.ok || !a.doc) {
    return { ok: false, changes: [], summary: { breaking: 0, nonBreaking: 0, uncertain: 0, total: 0 }, paths: [], error: a.error };
  }

  const beforePaths = b.doc.paths as Record<string, JsonObj>;
  const afterPaths = a.doc.paths as Record<string, JsonObj>;
  const allPaths = Array.from(new Set([...Object.keys(beforePaths), ...Object.keys(afterPaths)])).sort();
  const changes: ApiContractChange[] = [];
  let seq = 0;
  const push = (c: Omit<ApiContractChange, 'id'>) => {
    seq++;
    changes.push({ id: `api-chg-${seq}`, ...c });
  };

  for (const apiPath of allPaths) {
    const bp = beforePaths[apiPath];
    const ap = afterPaths[apiPath];
    if (bp && !ap) {
      push({
        severity: 'breaking',
        path: apiPath,
        method: '*',
        kind: 'endpoint-removed',
        message: `Endpoint "${apiPath}" was removed.`,
        sourceSide: 'before',
        sourceLine: findApproxLine(beforeText, `"${apiPath}"`),
      });
      continue;
    }
    if (!bp && ap) {
      push({
        severity: 'non-breaking',
        path: apiPath,
        method: '*',
        kind: 'endpoint-added',
        message: `Endpoint "${apiPath}" was added.`,
        sourceSide: 'after',
        sourceLine: findApproxLine(afterText, `"${apiPath}"`),
      });
      continue;
    }

    for (const method of HTTP_METHODS) {
      const bm = bp[method] as JsonObj | undefined;
      const am = ap[method] as JsonObj | undefined;
      const upper = method.toUpperCase();
      if (bm && !am) {
        push({
          severity: 'breaking',
          path: apiPath,
          method: upper,
          kind: 'method-removed',
          message: `${upper} ${apiPath} was removed.`,
          sourceSide: 'before',
          sourceLine: findApproxLine(beforeText, `"${apiPath}"`),
        });
        continue;
      }
      if (!bm && am) {
        push({
          severity: 'non-breaking',
          path: apiPath,
          method: upper,
          kind: 'method-added',
          message: `${upper} ${apiPath} was added.`,
          sourceSide: 'after',
          sourceLine: findApproxLine(afterText, `"${apiPath}"`),
        });
        continue;
      }
      if (!bm || !am) continue;

      // Parameters comparison
      const bParams = new Map<string, JsonObj>();
      for (const p of (Array.isArray(bm.parameters) ? bm.parameters : []) as JsonObj[]) {
        if (typeof p.name === 'string') bParams.set(`${p.in || 'query'}:${p.name}`, p);
      }
      const aParams = new Map<string, JsonObj>();
      for (const p of (Array.isArray(am.parameters) ? am.parameters : []) as JsonObj[]) {
        if (typeof p.name === 'string') aParams.set(`${p.in || 'query'}:${p.name}`, p);
      }
      for (const [key, bpObj] of bParams.entries()) {
        if (!aParams.has(key)) {
          push({
            severity: 'breaking',
            path: apiPath,
            method: upper,
            kind: 'param-removed',
            message: `Parameter "${bpObj.name}" (${bpObj.in || 'query'}) removed from ${upper} ${apiPath}.`,
            fieldName: String(bpObj.name),
            sourceSide: 'before',
            sourceLine: findApproxLine(beforeText, `"${bpObj.name}"`),
          });
        } else {
          const apObj = aParams.get(key)!;
          if (!bpObj.required && apObj.required) {
            push({
              severity: 'breaking',
              path: apiPath,
              method: upper,
              kind: 'param-changed',
              message: `Parameter "${bpObj.name}" became required on ${upper} ${apiPath}.`,
              fieldName: String(bpObj.name),
              sourceSide: 'after',
              sourceLine: findApproxLine(afterText, `"${bpObj.name}"`),
            });
          }
        }
      }
      for (const [key, apObj] of aParams.entries()) {
        if (!bParams.has(key)) {
          const req = apObj.required === true;
          push({
            severity: req ? 'breaking' : 'non-breaking',
            path: apiPath,
            method: upper,
            kind: req ? 'param-added-required' : 'param-added-optional',
            message: `${req ? 'Required' : 'Optional'} parameter "${apObj.name}" added to ${upper} ${apiPath}.`,
            fieldName: String(apObj.name),
            sourceSide: 'after',
            sourceLine: findApproxLine(afterText, `"${apObj.name}"`),
          });
        }
      }

      // Responses comparison
      const bResps = (bm.responses || {}) as Record<string, JsonObj>;
      const aResps = (am.responses || {}) as Record<string, JsonObj>;
      const codes = Array.from(new Set([...Object.keys(bResps), ...Object.keys(aResps)])).sort();
      for (const code of codes) {
        const br = bResps[code];
        const ar = aResps[code];
        if (br && !ar) {
          push({
            severity: 'breaking',
            path: apiPath,
            method: upper,
            kind: 'response-removed',
            message: `Response ${code} removed from ${upper} ${apiPath}.`,
            sourceSide: 'before',
            sourceLine: findApproxLine(beforeText, `"${code}"`),
          });
          continue;
        }
        if (!br && ar) {
          push({
            severity: 'non-breaking',
            path: apiPath,
            method: upper,
            kind: 'response-added',
            message: `Response ${code} added to ${upper} ${apiPath}.`,
            sourceSide: 'after',
            sourceLine: findApproxLine(afterText, `"${code}"`),
          });
          continue;
        }

        const bsRaw = extractResponseSchema(b.doc, br);
        const asRaw = extractResponseSchema(a.doc, ar);
        if (!bsRaw.node && !asRaw.node) continue;
        const bResolved = resolveLocalSchema(b.doc, bsRaw.node);
        const aResolved = resolveLocalSchema(a.doc, asRaw.node);
        if (bResolved.uncertain || aResolved.uncertain) {
          push({
            severity: 'uncertain',
            path: apiPath,
            method: upper,
            kind: 'unresolved-schema',
            message: bResolved.uncertain || aResolved.uncertain || 'Unresolved response schema.',
            schemaRef: bResolved.ref || aResolved.ref,
            sourceSide: bResolved.uncertain ? 'before' : 'after',
            sourceLine: 1,
          });
          continue;
        }
        const bSchema = bResolved.schema!;
        const aSchema = aResolved.schema!;
        const bProps = (bSchema.properties || {}) as Record<string, JsonObj>;
        const aProps = (aSchema.properties || {}) as Record<string, JsonObj>;
        const bReq = new Set(Array.isArray(bSchema.required) ? bSchema.required : []);
        const aReq = new Set(Array.isArray(aSchema.required) ? aSchema.required : []);

        for (const field of Object.keys(bProps)) {
          if (!Object.prototype.hasOwnProperty.call(aProps, field)) {
            push({
              severity: 'breaking',
              path: apiPath,
              method: upper,
              kind: 'response-field-removed',
              message: `Response ${code} field "${field}" removed on ${upper} ${apiPath}${bsRaw.ref ? ` (schema ${bsRaw.ref})` : ''}.`,
              fieldName: field,
              schemaRef: bsRaw.ref,
              sourceSide: 'before',
              sourceLine: findApproxLine(beforeText, `"${field}"`),
            });
          } else {
            const bt = bProps[field]?.type;
            const at = aProps[field]?.type;
            if (bt !== at) {
              push({
                severity: 'breaking',
                path: apiPath,
                method: upper,
                kind: 'response-field-type-changed',
                message: `Response ${code} field "${field}" type changed from "${String(bt)}" to "${String(at)}".`,
                fieldName: field,
                schemaRef: asRaw.ref || bsRaw.ref,
                sourceSide: 'after',
                sourceLine: findApproxLine(afterText, `"${field}"`),
              });
            }
            if (bReq.has(field) && !aReq.has(field)) {
              push({
                severity: 'breaking',
                path: apiPath,
                method: upper,
                kind: 'response-field-required-changed',
                message: `Response ${code} field "${field}" is no longer required.`,
                fieldName: field,
                schemaRef: asRaw.ref || bsRaw.ref,
                sourceSide: 'after',
                sourceLine: findApproxLine(afterText, `"${field}"`),
              });
            }
            const bEnum = Array.isArray(bProps[field]?.enum) ? (bProps[field].enum as unknown[]).map(String) : null;
            const aEnum = Array.isArray(aProps[field]?.enum) ? (aProps[field].enum as unknown[]).map(String) : null;
            if (bEnum && aEnum) {
              for (const val of bEnum) {
                if (!aEnum.includes(val)) {
                  push({
                    severity: 'breaking',
                    path: apiPath,
                    method: upper,
                    kind: 'enum-value-removed',
                    message: `Enum value "${val}" removed from response ${code} field "${field}".`,
                    fieldName: field,
                    sourceSide: 'before',
                    sourceLine: findApproxLine(beforeText, `"${val}"`),
                  });
                }
              }
            }
          }
        }
        for (const field of Object.keys(aProps)) {
          if (!Object.prototype.hasOwnProperty.call(bProps, field)) {
            push({
              severity: 'non-breaking',
              path: apiPath,
              method: upper,
              kind: 'response-field-added',
              message: `Response ${code} field "${field}" added on ${upper} ${apiPath}.`,
              fieldName: field,
              schemaRef: asRaw.ref,
              sourceSide: 'after',
              sourceLine: findApproxLine(afterText, `"${field}"`),
            });
          }
        }
      }
    }
  }

  return {
    ok: true,
    changes,
    summary: {
      breaking: changes.filter((c) => c.severity === 'breaking').length,
      nonBreaking: changes.filter((c) => c.severity === 'non-breaking').length,
      uncertain: changes.filter((c) => c.severity === 'uncertain').length,
      total: changes.length,
    },
    paths: allPaths,
  };
}

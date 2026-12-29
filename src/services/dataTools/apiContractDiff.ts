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
const MAX_SCHEMA_DIFF_DEPTH = 10;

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
    | 'request-body-added'
    | 'request-body-removed'
    | 'request-field-removed'
    | 'request-field-added-required'
    | 'request-field-added-optional'
    | 'request-field-type-changed'
    | 'request-field-required-changed'
    | 'request-field-nullable-changed'
    | 'response-removed'
    | 'response-added'
    | 'response-field-removed'
    | 'response-field-added'
    | 'response-field-type-changed'
    | 'response-field-required-changed'
    | 'response-field-nullable-changed'
    | 'enum-value-removed'
    | 'enum-value-added'
    | 'unresolved-schema';
  message: string;
  fieldName?: string;
  schemaRef?: string;
  beforeValue?: string;
  afterValue?: string;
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
  methods: string[];
  error?: string;
}

type JsonObj = Record<string, unknown>;

function buildLineIndex(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function findApproxLine(rawText: string, lineStarts: number[], needle: string): number {
  if (!rawText || !needle) return 1;
  const idx = rawText.indexOf(needle);
  if (idx < 0) return 1;
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= idx) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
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

function isSchemaNullable(s: JsonObj | undefined): boolean {
  if (!s) return false;
  if (s.nullable === true) return true;
  if (Array.isArray(s.type) && s.type.includes('null')) return true;
  return false;
}

function primarySchemaType(s: JsonObj | undefined): string {
  if (!s) return 'unknown';
  if (Array.isArray(s.type)) {
    const nonNull = s.type.filter((t) => t !== 'null');
    return nonNull.length > 0 ? nonNull.map(String).join('|') : 'null';
  }
  if (typeof s.type === 'string') return s.type;
  if (s.properties) return 'object';
  return 'unknown';
}

function extractResponseSchema(responseObj: JsonObj): { node: unknown; ref?: string } {
  const content = responseObj.content as JsonObj | undefined;
  const appJson = content?.['application/json'] as JsonObj | undefined;
  if (appJson?.schema) {
    const raw = appJson.schema as JsonObj;
    return { node: raw, ref: typeof raw.$ref === 'string' ? raw.$ref : undefined };
  }
  if (responseObj.schema) {
    const raw = responseObj.schema as JsonObj;
    return { node: raw, ref: typeof raw.$ref === 'string' ? raw.$ref : undefined };
  }
  return { node: null };
}

function extractRequestBodySchema(opObj: JsonObj): { node: unknown; ref?: string; required?: boolean } {
  const rb = opObj.requestBody as JsonObj | undefined;
  if (rb && typeof rb === 'object') {
    const content = rb.content as JsonObj | undefined;
    const appJson = content?.['application/json'] as JsonObj | undefined;
    if (appJson?.schema) {
      const raw = appJson.schema as JsonObj;
      return { node: raw, ref: typeof raw.$ref === 'string' ? raw.$ref : undefined, required: Boolean(rb.required) };
    }
  }
  // Swagger 2.0 body parameter fallback
  const params = Array.isArray(opObj.parameters) ? (opObj.parameters as JsonObj[]) : [];
  const bodyParam = params.find((p) => p && p.in === 'body' && p.schema);
  if (bodyParam) {
    const raw = bodyParam.schema as JsonObj;
    return { node: raw, ref: typeof raw.$ref === 'string' ? raw.$ref : undefined, required: Boolean(bodyParam.required) };
  }
  return { node: null };
}

function parseSpec(text: string, label: string): { ok: boolean; doc?: JsonObj; error?: string } {
  if (!text || !text.trim()) return { ok: false, error: `${label} specification is empty.` };
  if (text.length > MAX_OPENAPI_BYTES) return { ok: false, error: `${label} exceeds ${MAX_OPENAPI_BYTES} byte limit.` };
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && /^(?:openapi|swagger)\s*:/im.test(trimmed)) {
    return {
      ok: false,
      error: `${label}: YAML OpenAPI input is not currently supported. Convert to OpenAPI 3.x or Swagger 2.0 JSON first.`,
    };
  }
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

export function formatApiDiffReportJson(diff: ApiContractDiffResult): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      ok: diff.ok,
      summary: diff.summary,
      changes: diff.changes.map((c) => ({
        severity: c.severity,
        method: c.method,
        path: c.path,
        kind: c.kind,
        fieldName: c.fieldName,
        schemaRef: c.schemaRef,
        beforeValue: c.beforeValue,
        afterValue: c.afterValue,
        message: c.message,
      })),
    },
    null,
    2,
  );
}

export function diffApiContracts(beforeText: string, afterText: string): ApiContractDiffResult {
  const b = parseSpec(beforeText, 'Before');
  if (!b.ok || !b.doc) {
    return { ok: false, changes: [], summary: { breaking: 0, nonBreaking: 0, uncertain: 0, total: 0 }, paths: [], methods: [], error: b.error };
  }
  const a = parseSpec(afterText, 'After');
  if (!a.ok || !a.doc) {
    return { ok: false, changes: [], summary: { breaking: 0, nonBreaking: 0, uncertain: 0, total: 0 }, paths: [], methods: [], error: a.error };
  }

  const bLines = buildLineIndex(beforeText);
  const aLines = buildLineIndex(afterText);
  const beforePaths = b.doc.paths as Record<string, JsonObj>;
  const afterPaths = a.doc.paths as Record<string, JsonObj>;
  const allPaths = Array.from(new Set([...Object.keys(beforePaths), ...Object.keys(afterPaths)])).sort();
  const seenMethods = new Set<string>();
  const changes: ApiContractChange[] = [];
  let seq = 0;
  const push = (c: Omit<ApiContractChange, 'id'>) => {
    seq++;
    seenMethods.add(c.method);
    changes.push({ id: `api-chg-${seq}`, ...c });
  };

  const diffSchemaProperties = (args: {
    direction: 'request' | 'response';
    apiPath: string;
    upper: string;
    label: string;
    bNode: unknown;
    aNode: unknown;
    bRef?: string;
    aRef?: string;
    fieldPrefix: string;
    depth: number;
    visitedRefs: Set<string>;
  }) => {
    if (args.depth > MAX_SCHEMA_DIFF_DEPTH) {
      push({
        severity: 'uncertain',
        path: args.apiPath,
        method: args.upper,
        kind: 'unresolved-schema',
        message: `Schema diff depth limit reached at "${args.fieldPrefix || '$'}" (${args.label}).`,
        sourceSide: 'after',
        sourceLine: 1,
      });
      return;
    }
    const bResolved = resolveLocalSchema(b.doc!, args.bNode, args.visitedRefs);
    const aResolved = resolveLocalSchema(a.doc!, args.aNode, args.visitedRefs);
    if (bResolved.uncertain || aResolved.uncertain) {
      push({
        severity: 'uncertain',
        path: args.apiPath,
        method: args.upper,
        kind: 'unresolved-schema',
        message: bResolved.uncertain || aResolved.uncertain || `Unresolved ${args.direction} schema.`,
        schemaRef: bResolved.ref || aResolved.ref,
        sourceSide: bResolved.uncertain ? 'before' : 'after',
        sourceLine: 1,
      });
      return;
    }
    const bSchema = bResolved.schema!;
    const aSchema = aResolved.schema!;
    const bProps = (bSchema.properties || {}) as Record<string, JsonObj>;
    const aProps = (aSchema.properties || {}) as Record<string, JsonObj>;
    const bReq = new Set(Array.isArray(bSchema.required) ? bSchema.required : []);
    const aReq = new Set(Array.isArray(aSchema.required) ? aSchema.required : []);
    const refTag = args.aRef || args.bRef || aResolved.ref || bResolved.ref;

    const nextVisited = new Set(args.visitedRefs);
    if (bResolved.ref) nextVisited.add(bResolved.ref);
    if (aResolved.ref) nextVisited.add(aResolved.ref);

    for (const field of Object.keys(bProps)) {
      const qualified = args.fieldPrefix ? `${args.fieldPrefix}.${field}` : field;
      if (!Object.prototype.hasOwnProperty.call(aProps, field)) {
        push({
          severity: 'breaking',
          path: args.apiPath,
          method: args.upper,
          kind: args.direction === 'request' ? 'request-field-removed' : 'response-field-removed',
          message: `${args.label} field "${qualified}" removed on ${args.upper} ${args.apiPath}${refTag ? ` (schema ${refTag})` : ''}.`,
          fieldName: qualified,
          schemaRef: args.bRef || refTag,
          beforeValue: primarySchemaType(bProps[field]),
          afterValue: '(removed)',
          sourceSide: 'before',
          sourceLine: findApproxLine(beforeText, bLines, `"${field}"`),
        });
        continue;
      }

      const bpField = bProps[field];
      const apField = aProps[field];
      const bt = primarySchemaType(bpField);
      const at = primarySchemaType(apField);
      if (bt !== at) {
        push({
          severity: 'breaking',
          path: args.apiPath,
          method: args.upper,
          kind: args.direction === 'request' ? 'request-field-type-changed' : 'response-field-type-changed',
          message: `${args.label} field "${qualified}" type changed from "${bt}" to "${at}".`,
          fieldName: qualified,
          schemaRef: refTag,
          beforeValue: bt,
          afterValue: at,
          sourceSide: 'after',
          sourceLine: findApproxLine(afterText, aLines, `"${field}"`),
        });
      }

      const wasReq = bReq.has(field);
      const isReq = aReq.has(field);
      if (wasReq !== isReq) {
        const isBreaking = args.direction === 'request' ? (!wasReq && isReq) : (wasReq && !isReq);
        push({
          severity: isBreaking ? 'breaking' : 'non-breaking',
          path: args.apiPath,
          method: args.upper,
          kind: args.direction === 'request' ? 'request-field-required-changed' : 'response-field-required-changed',
          message: `${args.label} field "${qualified}" changed from ${wasReq ? 'required' : 'optional'} to ${isReq ? 'required' : 'optional'}.`,
          fieldName: qualified,
          schemaRef: refTag,
          beforeValue: wasReq ? 'required' : 'optional',
          afterValue: isReq ? 'required' : 'optional',
          sourceSide: 'after',
          sourceLine: findApproxLine(afterText, aLines, `"${field}"`),
        });
      }

      const wasNull = isSchemaNullable(bpField);
      const isNull = isSchemaNullable(apField);
      if (wasNull !== isNull) {
        // Response becoming nullable can break clients; request dropping nullable can break callers.
        const isBreaking = args.direction === 'response' ? (!wasNull && isNull) : (wasNull && !isNull);
        push({
          severity: isBreaking ? 'breaking' : 'non-breaking',
          path: args.apiPath,
          method: args.upper,
          kind: args.direction === 'request' ? 'request-field-nullable-changed' : 'response-field-nullable-changed',
          message: `${args.label} field "${qualified}" nullable changed from ${String(wasNull)} to ${String(isNull)}.`,
          fieldName: qualified,
          schemaRef: refTag,
          beforeValue: `nullable:${String(wasNull)}`,
          afterValue: `nullable:${String(isNull)}`,
          sourceSide: 'after',
          sourceLine: findApproxLine(afterText, aLines, `"${field}"`),
        });
      }

      const bEnum = Array.isArray(bpField?.enum) ? (bpField.enum as unknown[]).map(String) : null;
      const aEnum = Array.isArray(apField?.enum) ? (apField.enum as unknown[]).map(String) : null;
      if (bEnum && aEnum) {
        for (const val of bEnum) {
          if (!aEnum.includes(val)) {
            push({
              severity: 'breaking',
              path: args.apiPath,
              method: args.upper,
              kind: 'enum-value-removed',
              message: `Enum value "${val}" removed from ${args.label} field "${qualified}".`,
              fieldName: qualified,
              beforeValue: val,
              afterValue: '(removed)',
              sourceSide: 'before',
              sourceLine: findApproxLine(beforeText, bLines, `"${val}"`),
            });
          }
        }
        for (const val of aEnum) {
          if (!bEnum.includes(val)) {
            push({
              severity: args.direction === 'response' ? 'uncertain' : 'non-breaking',
              path: args.apiPath,
              method: args.upper,
              kind: 'enum-value-added',
              message: `Enum value "${val}" added to ${args.label} field "${qualified}"${args.direction === 'response' ? ' (review exhaustive client switches).' : '.'}`,
              fieldName: qualified,
              beforeValue: '(absent)',
              afterValue: val,
              sourceSide: 'after',
              sourceLine: findApproxLine(afterText, aLines, `"${val}"`),
            });
          }
        }
      }

      if (bpField?.properties || apField?.properties || bpField?.$ref || apField?.$ref) {
        if (bt === 'object' && at === 'object' || bpField?.$ref || apField?.$ref) {
          diffSchemaProperties({
            direction: args.direction,
            apiPath: args.apiPath,
            upper: args.upper,
            label: args.label,
            bNode: bpField,
            aNode: apField,
            bRef: typeof bpField?.$ref === 'string' ? bpField.$ref : undefined,
            aRef: typeof apField?.$ref === 'string' ? apField.$ref : undefined,
            fieldPrefix: qualified,
            depth: args.depth + 1,
            visitedRefs: nextVisited,
          });
        }
      }
    }

    for (const field of Object.keys(aProps)) {
      if (!Object.prototype.hasOwnProperty.call(bProps, field)) {
        const qualified = args.fieldPrefix ? `${args.fieldPrefix}.${field}` : field;
        const isReq = aReq.has(field);
        if (args.direction === 'request') {
          push({
            severity: isReq ? 'breaking' : 'non-breaking',
            path: args.apiPath,
            method: args.upper,
            kind: isReq ? 'request-field-added-required' : 'request-field-added-optional',
            message: `${isReq ? 'Required' : 'Optional'} ${args.label} field "${qualified}" added on ${args.upper} ${args.apiPath}.`,
            fieldName: qualified,
            schemaRef: args.aRef || refTag,
            beforeValue: '(absent)',
            afterValue: `${primarySchemaType(aProps[field])}${isReq ? ' (required)' : ' (optional)'}`,
            sourceSide: 'after',
            sourceLine: findApproxLine(afterText, aLines, `"${field}"`),
          });
        } else {
          push({
            severity: 'non-breaking',
            path: args.apiPath,
            method: args.upper,
            kind: 'response-field-added',
            message: `${args.label} field "${qualified}" added on ${args.upper} ${args.apiPath}.`,
            fieldName: qualified,
            schemaRef: args.aRef || refTag,
            beforeValue: '(absent)',
            afterValue: primarySchemaType(aProps[field]),
            sourceSide: 'after',
            sourceLine: findApproxLine(afterText, aLines, `"${field}"`),
          });
        }
      }
    }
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
        sourceLine: findApproxLine(beforeText, bLines, `"${apiPath}"`),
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
        sourceLine: findApproxLine(afterText, aLines, `"${apiPath}"`),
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
          sourceLine: findApproxLine(beforeText, bLines, `"${apiPath}"`),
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
          sourceLine: findApproxLine(afterText, aLines, `"${apiPath}"`),
        });
        continue;
      }
      if (!bm || !am) continue;

      // Parameters comparison (with local $ref support)
      const resolveParam = (doc: JsonObj, p: JsonObj): JsonObj | null => {
        if (typeof p.$ref === 'string') return resolveLocalSchema(doc, p).schema;
        return p;
      };
      const bParams = new Map<string, JsonObj>();
      for (const raw of (Array.isArray(bm.parameters) ? bm.parameters : []) as JsonObj[]) {
        const p = resolveParam(b.doc, raw);
        if (p && typeof p.name === 'string' && p.in !== 'body') bParams.set(`${p.in || 'query'}:${p.name}`, p);
      }
      const aParams = new Map<string, JsonObj>();
      for (const raw of (Array.isArray(am.parameters) ? am.parameters : []) as JsonObj[]) {
        const p = resolveParam(a.doc, raw);
        if (p && typeof p.name === 'string' && p.in !== 'body') aParams.set(`${p.in || 'query'}:${p.name}`, p);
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
            sourceLine: findApproxLine(beforeText, bLines, `"${bpObj.name}"`),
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
              beforeValue: 'optional',
              afterValue: 'required',
              sourceSide: 'after',
              sourceLine: findApproxLine(afterText, aLines, `"${bpObj.name}"`),
            });
          } else if (bpObj.required && !apObj.required) {
            push({
              severity: 'non-breaking',
              path: apiPath,
              method: upper,
              kind: 'param-changed',
              message: `Parameter "${bpObj.name}" became optional on ${upper} ${apiPath}.`,
              fieldName: String(bpObj.name),
              beforeValue: 'required',
              afterValue: 'optional',
              sourceSide: 'after',
              sourceLine: findApproxLine(afterText, aLines, `"${bpObj.name}"`),
            });
          }
          const bpt = primarySchemaType((bpObj.schema as JsonObj | undefined) ?? bpObj);
          const apt = primarySchemaType((apObj.schema as JsonObj | undefined) ?? apObj);
          if (bpt !== apt && bpt !== 'unknown' && apt !== 'unknown') {
            push({
              severity: 'breaking',
              path: apiPath,
              method: upper,
              kind: 'param-changed',
              message: `Parameter "${bpObj.name}" type changed from "${bpt}" to "${apt}" on ${upper} ${apiPath}.`,
              fieldName: String(bpObj.name),
              beforeValue: bpt,
              afterValue: apt,
              sourceSide: 'after',
              sourceLine: findApproxLine(afterText, aLines, `"${bpObj.name}"`),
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
            beforeValue: '(absent)',
            afterValue: req ? 'required' : 'optional',
            sourceSide: 'after',
            sourceLine: findApproxLine(afterText, aLines, `"${apObj.name}"`),
          });
        }
      }

      // Request body comparison
      const bReqBody = extractRequestBodySchema(bm);
      const aReqBody = extractRequestBodySchema(am);
      if (bReqBody.node && !aReqBody.node) {
        push({
          severity: 'breaking',
          path: apiPath,
          method: upper,
          kind: 'request-body-removed',
          message: `Request body removed from ${upper} ${apiPath}.`,
          sourceSide: 'before',
          sourceLine: findApproxLine(beforeText, bLines, '"requestBody"'),
        });
      } else if (!bReqBody.node && aReqBody.node) {
        push({
          severity: aReqBody.required ? 'breaking' : 'non-breaking',
          path: apiPath,
          method: upper,
          kind: 'request-body-added',
          message: `${aReqBody.required ? 'Required' : 'Optional'} request body added to ${upper} ${apiPath}.`,
          sourceSide: 'after',
          sourceLine: findApproxLine(afterText, aLines, '"requestBody"'),
        });
      } else if (bReqBody.node && aReqBody.node) {
        diffSchemaProperties({
          direction: 'request',
          apiPath,
          upper,
          label: 'Request body',
          bNode: bReqBody.node,
          aNode: aReqBody.node,
          bRef: bReqBody.ref,
          aRef: aReqBody.ref,
          fieldPrefix: '',
          depth: 0,
          visitedRefs: new Set<string>(),
        });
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
            sourceLine: findApproxLine(beforeText, bLines, `"${code}"`),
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
            sourceLine: findApproxLine(afterText, aLines, `"${code}"`),
          });
          continue;
        }

        const bsRaw = extractResponseSchema(br);
        const asRaw = extractResponseSchema(ar);
        if (!bsRaw.node && !asRaw.node) continue;
        diffSchemaProperties({
          direction: 'response',
          apiPath,
          upper,
          label: `Response ${code}`,
          bNode: bsRaw.node,
          aNode: asRaw.node,
          bRef: bsRaw.ref,
          aRef: asRaw.ref,
          fieldPrefix: '',
          depth: 0,
          visitedRefs: new Set<string>(),
        });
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
    methods: Array.from(seenMethods).sort(),
  };
}

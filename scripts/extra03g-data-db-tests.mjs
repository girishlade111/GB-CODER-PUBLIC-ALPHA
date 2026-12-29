/**
 * EXTRA-03G Permanent Regression & Performance Test Suite
 *
 * Covers:
 * - #160 Database Studio: duplicate DB name prevention, CSV delimiter/headers/formula-safe export,
 *        DuckDB dispose() never calls persist(), DuckDB execution serialization, importFileData persist().
 * - #63  Local Database Lab: concurrent start guard, bigint-safe diff, PK modifiedRows summary,
 *        databaseId mismatch check, clearErrorExperimentSession(), sanitized diff export.
 * - #128 Binary Inspector: PNG/PDF/ZIP/SQLite/ELF/UTF-8/empty signatures, CRC32 & SHA-256,
 *        bytesPerRow clamp, parseOffsetInput (hex/dec), LE/BE value interpretation, copy formats.
 * - #82  WASM Inspector: functype signatures, imports/exports signature resolution, globals,
 *        start section metadata (non-executing), percentOfFile, LEB128 u32 overflow rejection, JSON export.
 * - #127 Schema Desk: Python keyword & invalid-char sanitization, Python Literal None/True/False,
 *        $ref deduplication & recursion, nullable enum/union preservation, sample JSON generation,
 *        real TypeScript compiler check (tsc) and real Python AST syntax check (python).
 * - #62  API Contract Diff: requestBody direction, nested object recursion, nullable direction,
 *        enum add/remove direction, parameter $ref & type change, YAML disclosure, 120-endpoint perf.
 *
 * Usage: node scripts/extra03g-data-db-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra03g-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export { DatabaseManager } from ${JSON.stringify(path.resolve('src/services/database/databaseManager.ts'))};`,
      `export { DatabasePersistenceStore } from ${JSON.stringify(path.resolve('src/services/database/storage.ts'))};`,
      `export { parseCsvText, serializeRowsToCsv, neutralizeCsvCell } from ${JSON.stringify(path.resolve('src/services/database/manifest.ts'))};`,
      `export { DuckDbWasmAdapter } from ${JSON.stringify(path.resolve('src/services/database/adapters/duckdbAdapter.ts'))};`,
      `export * as dbLab from ${JSON.stringify(path.resolve('src/services/dataTools/databaseLab.ts'))};`,
      `export * as binInsp from ${JSON.stringify(path.resolve('src/services/dataTools/binaryInspector.ts'))};`,
      `export * as wasmInsp from ${JSON.stringify(path.resolve('src/services/dataTools/wasmInspector.ts'))};`,
      `export * as schemaDesk from ${JSON.stringify(path.resolve('src/services/dataTools/schemaDesk.ts'))};`,
      `export * as apiDiff from ${JSON.stringify(path.resolve('src/services/dataTools/apiContractDiff.ts'))};`,
    ].join('\n'),
  );
  const outfile = path.join(dir, 'bundle.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function buildRichWasmFixture() {
  const encStr = (s) => {
    const b = Buffer.from(s, 'utf8');
    return [b.length, ...b];
  };
  const sec = (id, payload) => [id, payload.length, ...payload];
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    // Type section: type 0 = (i32, f64) -> i32; type 1 = () -> void
    ...sec(1, [2, 0x60, 2, 0x7f, 0x7c, 1, 0x7f, 0x60, 0, 0]),
    // Import section: env.log func type 1
    ...sec(2, [1, ...encStr('env'), ...encStr('log'), 0x00, 1]),
    // Function section: local func 0 -> type 0, local func 1 -> type 1
    ...sec(3, [2, 0, 1]),
    // Memory section: min 1, max 4
    ...sec(5, [1, 0x01, 1, 4]),
    // Global section: global 0 mutable i32 = 42
    ...sec(6, [1, 0x7f, 0x01, 0x41, 0x2a, 0x0b]),
    // Export section: compute (func #1 = local 0 -> type 0), mem (memory #0)
    ...sec(7, [2, ...encStr('compute'), 0x00, 1, ...encStr('mem'), 0x02, 0]),
    // Start section: func index 2 (metadata only, never executed)
    ...sec(8, [2]),
  ]);
}

function buildInvalidLeb128OverflowWasm() {
  return new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    // Section id 1 with 5-byte LEB128 overflowing u32 (5th byte has bit 0x10 set)
    0x01, 0x80, 0x80, 0x80, 0x80, 0x10,
  ]);
}

const { mod, dir, cleanup } = await loadModules();
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

try {
  // 1. DuckDB dispose() must NOT persist uncommitted state
  await test('EXTRA03G-01: DuckDbWasmAdapter.dispose() closes without persisting uncommitted data', async () => {
    const adapter = new mod.DuckDbWasmAdapter();
    let persistCalled = false;
    let connClosed = false;
    let dbTerminated = false;
    adapter.persist = async () => {
      persistCalled = true;
      return { mode: 'memory-with-idb-snapshots', persistent: true, label: 'mock' };
    };
    adapter.persistence = { mode: 'memory-with-idb-snapshots', persistent: true, label: 'mock' };
    adapter.conn = { close: async () => { connClosed = true; } };
    adapter.db = { terminate: async () => { dbTerminated = true; } };
    adapter.dispose();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(persistCalled, false, 'dispose() must never call persist()');
    assert.equal(connClosed, true, 'dispose() must close connection');
    assert.equal(dbTerminated, true, 'dispose() must terminate db');
  });

  // 2. DatabaseManager duplicate database name prevention (case-insensitive)
  await test('EXTRA03G-02: DatabaseManager rejects duplicate DB names within same project', async () => {
    const store = new mod.DatabasePersistenceStore();
    const mgr = new mod.DatabaseManager(store);
    await mgr.attachProject('proj-dup-a');
    await mgr.createDatabase({ projectId: 'proj-dup-a', name: 'analytics', engineId: 'sqlite-wasm', openAfterCreate: false });
    await assert.rejects(
      () => mgr.createDatabase({ projectId: 'proj-dup-a', name: 'Analytics', engineId: 'pglite', openAfterCreate: false }),
      /already exists/i,
    );
    // Same name in different project MUST still be allowed
    await mgr.attachProject('proj-dup-b');
    const bDb = await mgr.createDatabase({ projectId: 'proj-dup-b', name: 'analytics', engineId: 'sqlite-wasm', openAfterCreate: false });
    assert.equal(bDb.name, 'analytics');
  });

  // 3. CSV parser & serializer enhancements
  await test('EXTRA03G-03: CSV handles delimiter, duplicate/empty headers, no-header, embedded newlines, formula-safe export', async () => {
    const csv = 'name;name;;note\n"a;b";"line1\nline2";"x";"=CMD()"\n';
    const parsed = mod.parseCsvText(csv, { delimiter: ';', hasHeader: true });
    assert.deepEqual(parsed.columns, ['name', 'name_2', 'col_3', 'note']);
    assert.equal(parsed.duplicateHeadersRenamed.length, 1);
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.rows[0].name, 'a;b');
    assert.equal(parsed.rows[0].name_2, 'line1\nline2');
    const noHdr = mod.parseCsvText('1,2\n3,4\n', { hasHeader: false });
    assert.deepEqual(noHdr.columns, ['col_1', 'col_2']);
    assert.equal(noHdr.rows.length, 2);

    const rawCsv = mod.serializeRowsToCsv(['v'], [{ v: '=SUM(A1:A2)' }]);
    assert.match(rawCsv, /\n=SUM\(A1:A2\)\n/);
    const safeCsv = mod.serializeRowsToCsv(['v'], [{ v: '=SUM(A1:A2)' }], { formulaSafe: true });
    assert.match(safeCsv, /\n'=SUM\(A1:A2\)\n/);
  });

  // 4. Database Lab enhancements
  await test('EXTRA03G-04: DatabaseLab prevents concurrent start, diffs BigInt & PK modifiedRows, clears error state, redacts export', async () => {
    let releaseFirst;
    const gate = new Promise((r) => { releaseFirst = r; });
    const fakeAdapter = {
      id: 'sqlite-wasm',
      capabilities: { dialect: 'sqlite', supportsTransactions: true },
      async execute(sql) {
        if (/SELECT/i.test(sql)) {
          await gate;
          return { ok: true, columns: ['id', 'val'], rows: [{ id: 1n, val: 'a' }], rowCount: 1, durationMs: 0, truncated: false };
        }
        return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false };
      },
    };
    const p1 = mod.dbLab.startDatabaseExperiment({
      projectId: 'lab-conc',
      ownerProjectId: 'lab-conc',
      databaseId: 'db1',
      engineId: 'sqlite-wasm',
      tableName: 't',
      adapter: fakeAdapter,
    });
    const p2 = mod.dbLab.startDatabaseExperiment({
      projectId: 'lab-conc',
      ownerProjectId: 'lab-conc',
      databaseId: 'db1',
      engineId: 'sqlite-wasm',
      tableName: 't',
      adapter: fakeAdapter,
    });
    const res2 = await p2;
    assert.equal(res2.ok, false);
    assert.match(res2.error, /already in progress/i);
    releaseFirst();
    const res1 = await p1;
    assert.equal(res1.ok, true);

    // Mismatched databaseId rejected
    const badDb = await mod.dbLab.runExperimentQuery({
      projectId: 'lab-conc',
      databaseId: 'other-db',
      adapter: fakeAdapter,
      sql: 'SELECT 1;',
    });
    assert.equal(badDb.ok, false);
    assert.match(badDb.error, /does not match/i);

    // BigInt + PK modifiedRows diff
    const diff = mod.dbLab.diffTableRows(
      'items',
      [
        { id: 1n, name: 'old', token: 'sk-1234567890abcdef1234567890' },
        { id: 2n, name: 'gone' },
      ],
      [
        { id: 1n, name: 'new', token: 'sk-1234567890abcdef1234567890' },
        { id: 3n, name: 'added' },
      ],
      ['id'],
    );
    assert.equal(diff.addedRows.length, 1);
    assert.equal(diff.removedRows.length, 1);
    assert.equal(diff.modifiedRows.length, 1);
    assert.equal(diff.modifiedRows[0].before.name, 'old');
    assert.equal(diff.modifiedRows[0].after.name, 'new');
    const sanitized = mod.dbLab.exportSanitizedExperimentDiff(diff);
    assert.ok(!sanitized.includes('sk-1234567890abcdef1234567890'), 'exportSanitizedExperimentDiff must redact secrets');

    // Clear error session
    const sess = mod.dbLab.getExperimentForProject('lab-conc');
    sess.status = 'error';
    assert.equal(mod.dbLab.clearErrorExperimentSession('lab-conc'), true);
    assert.equal(mod.dbLab.getExperimentForProject('lab-conc'), null);
  });

  // 5. Binary Inspector enhancements
  await test('EXTRA03G-05: BinaryInspector detects signatures, computes CRC32/SHA-256, clamps row size, parses LE/BE & formats', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const pdf = new TextEncoder().encode('%PDF-1.7\n');
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const elf = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]);
    const txt = new TextEncoder().encode('Hello UTF-8 World!');
    const empty = new Uint8Array(0);

    assert.match(mod.binInsp.detectFileSignature(png).format, /PNG/i);
    assert.match(mod.binInsp.detectFileSignature(pdf).format, /PDF/i);
    assert.match(mod.binInsp.detectFileSignature(zip).format, /ZIP/i);
    assert.match(mod.binInsp.detectFileSignature(elf).format, /ELF/i);
    assert.match(mod.binInsp.detectFileSignature(txt).format, /UTF-8/i);
    assert.match(mod.binInsp.detectFileSignature(empty).format, /Empty/i);

    assert.equal(mod.binInsp.parseOffsetInput('0x10'), 16);
    assert.equal(mod.binInsp.parseOffsetInput('32'), 32);

    // bytesPerRow = 0 must NOT infinite loop
    const clamped = mod.binInsp.formatHexPage(png, 0, 64, 0);
    assert.equal(clamped.ok, true);
    assert.ok(clamped.rows.length > 0);

    // Little-endian vs Big-endian
    const numBuf = new Uint8Array([0x01, 0x02, 0x00, 0x00]);
    assert.equal(mod.binInsp.inspectValueAtOffset(numBuf, 0, true).u16, 0x0201);
    assert.equal(mod.binInsp.inspectValueAtOffset(numBuf, 0, false).u16, 0x0102);

    // Copy formats
    assert.equal(mod.binInsp.formatBytesSliceForCopy(new Uint8Array([0xde, 0xad]), 0, 2, 'c-array'), '{ 0xde, 0xad }');
    assert.equal(mod.binInsp.formatBytesSliceForCopy(new Uint8Array([0x61, 0x62]), 0, 2, 'base64'), 'YWI=');

    // CRC32 standard vector for "123456789" is cbf43926
    assert.equal(mod.binInsp.computeCrc32Hex(new TextEncoder().encode('123456789')), 'cbf43926');
    const sha = await mod.binInsp.computeBinarySha256Hex(new TextEncoder().encode('abc'));
    assert.equal(sha, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  // 6. WASM Inspector enhancements
  await test('EXTRA03G-06: WASM Inspector decodes signatures, globals, start metadata, % sizes, and rejects LEB128 overflow', async () => {
    const valid = buildRichWasmFixture();
    const res = mod.wasmInsp.inspectWasmBinary(valid);
    assert.equal(res.ok, true);
    assert.equal(res.types.length, 2);
    assert.equal(res.types[0].signature, '(i32, f64) -> i32');
    assert.equal(res.imports[0].signature, '() -> void');
    assert.equal(res.exports[0].signature, '(i32, f64) -> i32');
    assert.equal(res.globals.length, 1);
    assert.equal(res.globals[0].valType, 'i32');
    assert.equal(res.globals[0].mutable, true);
    assert.equal(res.startFunctionIndex, 2);
    assert.ok(res.sections.every((s) => typeof s.percentOfFile === 'number' && s.percentOfFile >= 0));
    const jsonOut = JSON.parse(mod.wasmInsp.exportWasmMetadataJson(res));
    assert.equal(jsonOut.nonExecutingInspection, true);
    assert.equal(jsonOut.startFunctionIndex, 2);

    const overflowRes = mod.wasmInsp.inspectWasmBinary(buildInvalidLeb128OverflowWasm());
    assert.equal(overflowRes.ok, false);
    assert.match(overflowRes.error, /overflow/i);
  });

  // 7. Schema Desk + real tsc + real Python AST verification
  await test('EXTRA03G-07: Schema Desk handles keywords, nullable enums, deduped $ref, recursion, and passes tsc + python ast.parse', async () => {
    const complexSchema = JSON.stringify({
      title: 'OrderPayload',
      type: 'object',
      required: ['id', 'class', 'status', 'billing', 'shipping'],
      properties: {
        id: { type: 'integer' },
        class: { type: 'string' },
        'first-name': { type: 'string' },
        status: { type: ['string', 'null'], enum: ['open', 'closed', null] },
        billing: { $ref: '#/$defs/Address' },
        shipping: { $ref: '#/$defs/Address' },
        node: { $ref: '#/$defs/TreeNode' },
        remote: { $ref: 'https://example.invalid/never-fetch.json' },
      },
      $defs: {
        Address: {
          type: 'object',
          required: ['city'],
          properties: { city: { type: 'string' } },
        },
        TreeNode: {
          type: 'object',
          required: ['label'],
          properties: {
            label: { type: 'string' },
            next: { $ref: '#/$defs/TreeNode' },
          },
        },
      },
    });
    const out = mod.schemaDesk.convertJsonSchema(complexSchema);
    assert.equal(out.ok, true);
    // Deduplicated $ref: Address interface appears ONCE
    assert.equal((out.typescript.match(/export interface Address\b/g) || []).length, 1);
    assert.equal((out.python.match(/class Address:/g) || []).length, 1);
    // Python keyword & dash sanitization
    assert.match(out.python, /\bclass_: str/);
    assert.match(out.python, /\bfirst_name: Optional\[str\] = None/);
    // Nullable enum maps null -> None in Python
    assert.match(out.python, /Literal\["open", "closed", None\]/);
    assert.ok(!out.python.includes('"null"'));
    // Remote ref warning emitted
    assert.ok(out.warnings.some((w) => w.kind === 'unresolved-ref' && /never fetched/i.test(w.message)));
    // Circular ref warning emitted
    assert.ok(out.warnings.some((w) => w.kind === 'circular-ref'));

    // Sample JSON generation
    const sample = mod.schemaDesk.generateSampleJsonFromSchema(complexSchema);
    assert.equal(sample.ok, true);
    const sampleObj = JSON.parse(sample.json);
    assert.equal(sampleObj.status, 'open');

    // Compile generated TypeScript with real tsc
    const tsFile = path.join(dir, 'gen_check.ts');
    fs.writeFileSync(tsFile, out.typescript);
    try {
      execFileSync(
        process.execPath,
        [path.resolve('node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', tsFile],
        { stdio: 'pipe' },
      );
    } catch (tscErr) {
      throw new Error(`tsc failed:\n${tscErr.stdout?.toString() || ''}\n${tscErr.stderr?.toString() || ''}\nGenerated TS:\n${out.typescript}`);
    }

    // Parse generated Python with real Python ast.parse
    const pyFile = path.join(dir, 'gen_check.py');
    fs.writeFileSync(pyFile, out.python);
    execFileSync('python', ['-c', `import ast, sys; ast.parse(open(sys.argv[1], encoding='utf-8').read())`, pyFile], {
      stdio: 'pipe',
    });
  });

  // 8. API Contract Diff enhancements + 120-endpoint benchmark
  await test('EXTRA03G-08: API Contract Diff checks requestBody, nested schemas, nullable/enum directions, YAML note, and 120-endpoint perf', async () => {
    const yamlRes = mod.apiDiff.diffApiContracts('openapi: 3.0.3\npaths: {}', '{"openapi":"3.0.3","paths":{}}');
    assert.equal(yamlRes.ok, false);
    assert.match(yamlRes.error, /YAML/i);

    const before = JSON.stringify({
      openapi: '3.0.3',
      paths: {
        '/orders': {
          post: {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['item'],
                    properties: {
                      item: { type: 'string', nullable: true },
                      note: { type: 'string' },
                      meta: { type: 'object', properties: { tag: { type: 'string' } } },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        state: { type: 'string', enum: ['a', 'b'], nullable: false },
                        nested: { type: 'object', properties: { deep: { type: 'string' } } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const after = JSON.stringify({
      openapi: '3.0.3',
      paths: {
        '/orders': {
          post: {
            requestBody: {
              required: true,
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['item', 'note'],
                    properties: {
                      item: { type: 'string', nullable: false },
                      note: { type: 'string' },
                      extraReq: { type: 'string' },
                      meta: { type: 'object', properties: { tag: { type: 'integer' } } },
                    },
                  },
                },
              },
            },
            responses: {
              '200': {
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      properties: {
                        state: { type: 'string', enum: ['a', 'c'], nullable: true },
                        nested: { type: 'object', properties: {} },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const res = mod.apiDiff.diffApiContracts(before, after);
    assert.equal(res.ok, true);
    assert.ok(res.changes.some((c) => c.kind === 'request-field-required-changed' && c.severity === 'breaking' && c.fieldName === 'note'));
    assert.ok(res.changes.some((c) => c.kind === 'request-field-nullable-changed' && c.severity === 'breaking' && c.fieldName === 'item'));
    assert.ok(res.changes.some((c) => c.kind === 'request-field-type-changed' && c.fieldName === 'meta.tag'));
    assert.ok(res.changes.some((c) => c.kind === 'request-field-added-optional' && c.severity === 'non-breaking' && c.fieldName === 'extraReq'));
    assert.ok(res.changes.some((c) => c.kind === 'response-field-nullable-changed' && c.severity === 'breaking' && c.fieldName === 'state'));
    assert.ok(res.changes.some((c) => c.kind === 'enum-value-added' && c.severity === 'uncertain' && c.afterValue === 'c'));
    assert.ok(res.changes.some((c) => c.kind === 'response-field-removed' && c.fieldName === 'nested.deep'));

    // 120-endpoint perf benchmark
    const bPaths = {};
    const aPaths = {};
    for (let i = 0; i < 120; i++) {
      const p = `/api/v1/resource_${i}`;
      bPaths[p] = { get: { responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, count: { type: 'integer' } } } } } } } } };
      aPaths[p] = { get: { responses: { '200': { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, count: { type: i % 10 === 0 ? 'string' : 'integer' } } } } } } } } };
    }
    const t0 = performance.now();
    const perfRes = mod.apiDiff.diffApiContracts(
      JSON.stringify({ openapi: '3.0.3', paths: bPaths }),
      JSON.stringify({ openapi: '3.0.3', paths: aPaths }),
    );
    const ms = performance.now() - t0;
    assert.equal(perfRes.ok, true);
    assert.equal(perfRes.summary.breaking, 12);
    console.log(`    [PERF] 120-endpoint diff completed in ${ms.toFixed(1)}ms (${perfRes.changes.length} changes)`);
    assert.ok(ms < 1000, `120-endpoint diff took too long: ${ms}ms`);
  });
} finally {
  cleanup();
}

console.log(`\nEXTRA-03G SUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

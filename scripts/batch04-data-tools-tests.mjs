/**
 * Fast-Track Batch 04 Unit Tests:
 * Covers #63 (Database Lab isolation matrix, cross-project rejection, COMMIT guard,
 * rollback diff verification, native RO guard checks in SQLite/PGlite adapters),
 * #128 (Binary Inspector hex/ASCII/UTF-8, negative & EOF offset rejection, search & cancel),
 * #82  (WASM Inspector non-executing parse of valid module w/ imports, exports, memory,
 *       custom section + malformed/truncated/bad-magic/bad-version/LEB128 handling),
 * #127 (Schema Desk TS + Python, nested optional/nullable/enum, lossy warning,
 *       circular & unresolved local refs, mapping override),
 * #62  (API Contract Diff added/removed endpoint, removed response field + $ref link,
 *       required param added, unresolved remote ref -> uncertain).
 *
 * Run with: node scripts/batch04-data-tools-tests.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function loadMod(entryRel) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-b04-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [path.resolve(entryRel)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  return { mod: await import(pathToFileURL(outfile).href), tmpDir };
}

const dbLabB = await loadMod('src/services/dataTools/databaseLab.ts');
const binB = await loadMod('src/services/dataTools/binaryInspector.ts');
const wasmB = await loadMod('src/services/dataTools/wasmInspector.ts');
const schemaB = await loadMod('src/services/dataTools/schemaDesk.ts');
const apiB = await loadMod('src/services/dataTools/apiContractDiff.ts');

const dbLab = dbLabB.mod;
const bin = binB.mod;
const wasm = wasmB.mod;
const schema = schemaB.mod;
const api = apiB.mod;

// Helper to build a valid real WASM binary with type, import, func, memory, export, and custom sections.
function buildValidWasmFixture() {
  const encStr = (s) => {
    const b = Buffer.from(s, 'utf8');
    return [b.length, ...b];
  };
  const sec = (id, payload) => [id, payload.length, ...payload];
  const bytes = [
    0x00, 0x61, 0x73, 0x6d, // magic \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    // Section 1: type (1 func type: () -> i32)
    ...sec(1, [1, 0x60, 0, 1, 0x7f]),
    // Section 2: import (env.log: func type 0)
    ...sec(2, [1, ...encStr('env'), ...encStr('log'), 0x00, 0x00]),
    // Section 3: function (1 defined func: type 0)
    ...sec(3, [1, 0]),
    // Section 5: memory (min 1, max 2)
    ...sec(5, [1, 0x01, 1, 2]),
    // Section 7: export (add: func 1)
    ...sec(7, [1, ...encStr('getAnswer'), 0x00, 1]),
    // Section 0: custom ("name")
    ...sec(0, [...encStr('name'), 0xaa, 0xbb]),
  ];
  return new Uint8Array(bytes);
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\nFast-Track Batch 04: Data, Binary, WASM, Schema & API Tools Unit Tests\n');

try {
  await test('B04-63: DB Lab enforces native RO matrix honesty, cross-project denial, COMMIT block, and rollback diff', async () => {
    assert.equal(dbLab.DATABASE_ENGINE_ISOLATION_MATRIX['sqlite-wasm'].nativeReadOnlyEnforcement, 'supported');
    assert.equal(dbLab.DATABASE_ENGINE_ISOLATION_MATRIX['pglite'].nativeReadOnlyEnforcement, 'supported');
    assert.equal(dbLab.DATABASE_ENGINE_ISOLATION_MATRIX['duckdb-wasm'].nativeReadOnlyEnforcement, 'not-supported');

    // Confirm real adapter files implement engine-level read-only pragmas/settings
    const sqliteSrc = fs.readFileSync('src/services/database/adapters/sqliteAdapter.ts', 'utf8');
    const pgliteSrc = fs.readFileSync('src/services/database/adapters/pgliteAdapter.ts', 'utf8');
    assert.ok(sqliteSrc.includes('PRAGMA query_only = ON;'), 'SQLite adapter must enable native PRAGMA query_only');
    assert.ok(pgliteSrc.includes('SET default_transaction_read_only = on;'), 'PGlite adapter must enable native read-only');

    // Stateful transactional test adapter (contract check for DatabaseLab orchestration)
    let rows = [{ id: 1, name: 'Original' }, { id: 2, name: 'Second' }];
    let backupRows = null;
    const txAdapter = {
      id: 'sqlite-wasm',
      capabilities: { dialect: 'sqlite', supportsTransactions: true },
      execute: async (sql) => {
        if (/^BEGIN/i.test(sql)) { backupRows = structuredClone(rows); return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; }
        if (/^ROLLBACK/i.test(sql)) { if (backupRows) rows = backupRows; backupRows = null; return { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false }; }
        if (/^UPDATE/i.test(sql)) { rows[0] = { id: 1, name: 'Mutated' }; return { ok: true, columns: [], rows: [], rowCount: 0, rowsAffected: 1, durationMs: 0, truncated: false }; }
        return { ok: true, columns: ['id', 'name'], rows: structuredClone(rows), rowCount: rows.length, durationMs: 0, truncated: false };
      },
    };

    const cross = await dbLab.startDatabaseExperiment({
      projectId: 'proj-a', ownerProjectId: 'proj-b', databaseId: 'db1', engineId: 'sqlite-wasm', tableName: 'items', adapter: txAdapter,
    });
    assert.equal(cross.ok, false);

    const started = await dbLab.startDatabaseExperiment({
      projectId: 'proj-a', ownerProjectId: 'proj-a', databaseId: 'db1', engineId: 'sqlite-wasm', tableName: 'items', adapter: txAdapter,
    });
    assert.equal(started.ok, true);

    const blockedCommit = await dbLab.runExperimentQuery({ projectId: 'proj-a', adapter: txAdapter, sql: 'COMMIT;' });
    assert.equal(blockedCommit.ok, false);
    const blockedEnd = await dbLab.runExperimentQuery({ projectId: 'proj-a', adapter: txAdapter, sql: 'END;' });
    assert.equal(blockedEnd.ok, false);
    const blockedMulti = await dbLab.runExperimentQuery({ projectId: 'proj-a', adapter: txAdapter, sql: 'SELECT 1; COMMIT;' });
    assert.equal(blockedMulti.ok, false);
    const blockedAttach = await dbLab.runExperimentQuery({ projectId: 'proj-a', adapter: txAdapter, sql: "ATTACH 'evil.db' AS e;" });
    assert.equal(blockedAttach.ok, false);
    const blockedPragma = await dbLab.runExperimentQuery({ projectId: 'proj-a', adapter: txAdapter, sql: 'PRAGMA query_only = OFF;' });
    assert.equal(blockedPragma.ok, false);
    // Verify SQLite adapter honors skipPersist so uncommitted experiment writes never hit IndexedDB
    assert.ok(sqliteSrc.includes('!options.skipPersist'), 'SQLite adapter must skip auto-persist when skipPersist is true');

    const upd = await dbLab.runExperimentQuery({ projectId: 'proj-a', adapter: txAdapter, sql: "UPDATE items SET name='Mutated' WHERE id=1;" });
    assert.equal(upd.ok, true);
    assert.equal(upd.diff.identical, false);
    assert.equal(upd.diff.changedCount, 2);

    const rb = await dbLab.rollbackDatabaseExperiment({ projectId: 'proj-a', adapter: txAdapter });
    assert.equal(rb.ok, true);
    assert.equal(rb.diff.identical, true);
    assert.equal(rows[0].name, 'Original');
  });

  await test('B04-128: Binary inspector formats hex/ASCII, rejects negative & EOF offsets, searches & respects cancellation', () => {
    const sample = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x41, 0x42, 0xff, 0xfe]);
    const page = bin.formatHexPage(sample, 0, 16, 16);
    assert.equal(page.ok, true);
    assert.equal(page.rows.length, 1);
    assert.equal(page.rows[0].ascii, '.asmAB..');

    assert.equal(bin.formatHexPage(sample, -1).ok, false);
    assert.equal(bin.formatHexPage(sample, sample.length).ok, false);

    const pat = bin.parseByteSearchPattern('61 73 6d', 'hex');
    assert.equal(pat.ok, true);
    const hit = bin.searchBytePattern(sample, pat.pattern);
    assert.deepEqual(hit.matches, [1]);

    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const cancelled = bin.searchBytePattern(sample, pat.pattern, { signal: abortCtrl.signal });
    assert.equal(cancelled.cancelled, true);
    assert.equal(bin.formatBytesSliceForCopy(sample, 1, 4, 'hex'), '61 73 6d');
  });

  await test('B04-82: WASM inspector parses valid binary non-executing and rejects malformed/truncated inputs', () => {
    const valid = buildValidWasmFixture();
    const res = wasm.inspectWasmBinary(valid);
    assert.equal(res.ok, true);
    assert.equal(res.version, 1);
    assert.equal(res.sections.length, 6);
    assert.equal(res.imports[0].module, 'env');
    assert.equal(res.imports[0].name, 'log');
    assert.equal(res.exports[0].name, 'getAnswer');
    assert.equal(res.memories[0].min, 1);
    assert.equal(res.memories[0].max, 2);
    assert.equal(res.sections.find((s) => s.id === 0).customName, 'name');

    // Verify executable code never calls WebAssembly API (strip comments first)
    const wasmSrc = fs
      .readFileSync('src/services/dataTools/wasmInspector.ts', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    assert.ok(!/WebAssembly\.(compile|instantiate)/.test(wasmSrc), 'WASM inspector must never execute modules');

    // Malformed cases
    assert.equal(wasm.inspectWasmBinary(new Uint8Array([0x00, 0x01])).ok, false);
    assert.equal(wasm.inspectWasmBinary(new Uint8Array([1, 2, 3, 4, 1, 0, 0, 0])).ok, false);
    assert.equal(wasm.inspectWasmBinary(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 9, 0, 0, 0])).ok, false);
    assert.equal(wasm.inspectWasmBinary(valid.slice(0, valid.length - 5)).ok, false);
  });

  await test('B04-127: Schema Desk converts JSON Schema to TS & Python, preserves nested optionals/enums, flags lossy/circular/unresolved', () => {
    const raw = JSON.stringify({
      title: 'UserAccount',
      type: 'object',
      required: ['id', 'role'],
      properties: {
        id: { type: 'integer', minimum: 1 },
        role: { enum: ['admin', 'viewer'] },
        createdAt: { type: 'string', format: 'date-time', nullable: true },
        profile: {
          type: 'object',
          properties: {
            bio: { type: 'string' },
          },
        },
        selfRef: { $ref: '#' },
        badRef: { $ref: '#/$defs/Missing' },
      },
    });
    const out = schema.convertJsonSchema(raw);
    assert.equal(out.ok, true);
    assert.ok(out.typescript.includes('id: number;'));
    assert.ok(out.typescript.includes('createdAt?: string | null;'));
    assert.ok(out.typescript.includes('bio?: string;'));
    assert.ok(out.python.includes('Optional[str] = None'));
    assert.ok(out.warnings.some((w) => w.kind === 'lossy'));
    assert.ok(out.warnings.some((w) => w.kind === 'circular-ref'));
    assert.ok(out.warnings.some((w) => w.kind === 'unresolved-ref'));

    const bigOut = schema.convertJsonSchema(raw, { ...schema.DEFAULT_SCHEMA_MAPPINGS, integerTsType: 'bigint' });
    assert.ok(bigOut.typescript.includes('id: bigint;'));
  });

  await test('B04-62: API Contract Diff detects added/removed endpoints, removed response field w/ schemaRef, and uncertain remote $ref', () => {
    const before = JSON.stringify({
      openapi: '3.0.3',
      paths: {
        '/users': {
          get: {
            responses: {
              '200': {
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/User' } },
                },
              },
            },
          },
        },
        '/legacy': { get: { responses: { '200': { description: 'ok' } } } },
        '/ext': {
          get: {
            responses: {
              '200': {
                content: { 'application/json': { schema: { $ref: 'https://example.com/remote.json' } } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          User: { type: 'object', properties: { id: { type: 'string' }, email: { type: 'string' } } },
        },
      },
    });
    const after = JSON.stringify({
      openapi: '3.0.3',
      paths: {
        '/users': {
          get: {
            parameters: [{ name: 'orgId', in: 'query', required: true }],
            responses: {
              '200': {
                content: {
                  'application/json': { schema: { $ref: '#/components/schemas/User' } },
                },
              },
            },
          },
        },
        '/health': { get: { responses: { '200': { description: 'ok' } } } },
        '/ext': {
          get: {
            responses: {
              '200': {
                content: { 'application/json': { schema: { $ref: 'https://example.com/remote.json' } } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          User: { type: 'object', properties: { id: { type: 'string' } } },
        },
      },
    });
    const diff = api.diffApiContracts(before, after);
    assert.equal(diff.ok, true);
    assert.ok(diff.changes.some((c) => c.kind === 'endpoint-removed' && c.path === '/legacy'));
    assert.ok(diff.changes.some((c) => c.kind === 'endpoint-added' && c.path === '/health'));
    assert.ok(diff.changes.some((c) => c.kind === 'param-added-required' && c.fieldName === 'orgId'));
    const remField = diff.changes.find((c) => c.kind === 'response-field-removed' && c.fieldName === 'email');
    assert.ok(remField && remField.schemaRef === '#/components/schemas/User');
    assert.ok(diff.changes.some((c) => c.severity === 'uncertain' && c.path === '/ext'));
  });
} finally {
  for (const b of [dbLabB, binB, wasmB, schemaB, apiB]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

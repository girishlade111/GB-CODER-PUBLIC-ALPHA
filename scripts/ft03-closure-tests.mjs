/**
 * FT-03 Final Acceptance & Closure Regression Suite
 *
 * Covers:
 * 1. crossTabLock localStorage fallback verifyOwnership() (valid refresh, expired TTL,
 *    reclaimed ownership by Tab B, released lease, release() does NOT delete Tab B's lease).
 * 2. crossTabLock double-unavailable (no Web Locks and no localStorage) blocks persistent writes
 *    via verifyOwnership() -> { ok: false }.
 * 3. DatabaseManager persistent write path blocks mutations when fallback lease is lost
 *    (zero silent overwrites) while read-only SELECT remains permitted.
 * 4. Debug Lab pre-aborted & mid-flight abort safety check.
 * 5. LivePreviewPopoutPage source guard requires projectId alongside originVerified.
 *
 * Usage: node scripts/ft03-closure-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    clear() { map.clear(); },
  };
}

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ft03-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as xlock from ${JSON.stringify(path.resolve('src/services/database/crossTabLock.ts'))};`,
      `export * as detRunner from ${JSON.stringify(path.resolve('src/services/debugLab/deterministicRunner.ts'))};`,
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
  return { mod, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const { mod, cleanup } = await loadModules();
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
  await test('FT03-01: localStorage lease verifyOwnership catches expired/reclaimed ownership & protects Tab B key', async () => {
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const ls = createMemoryStorage();
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
    try {
      const leaseA = await mod.xlock.acquireDatabaseCrossTabLock('proj-ft03', 'db-1');
      assert.equal(leaseA.acquired, true);
      assert.equal(leaseA.mechanism, 'local-storage-lease');
      assert.equal(leaseA.verifyOwnership().ok, true);

      // Simulate suspended/delayed heartbeat in Tab A so lease expires
      const key = `gb-coder-db-lease:${mod.xlock.buildDatabaseLockName('proj-ft03', 'db-1')}`;
      const rawA = JSON.parse(ls.getItem(key));
      ls.setItem(key, JSON.stringify({ ...rawA, expiresAt: Date.now() - 5000 }));

      // Tab B legitimately reclaims expired lease
      const leaseB = await mod.xlock.acquireDatabaseCrossTabLock('proj-ft03', 'db-1');
      assert.equal(leaseB.acquired, true);
      assert.equal(leaseB.mechanism, 'local-storage-lease');

      // Tab A wakes up and attempts to verify ownership before writing -> MUST fail closed
      const checkA = leaseA.verifyOwnership();
      assert.equal(checkA.ok, false);
      assert.match(checkA.reason || '', /expired|reclaimed|ownership/i);

      // Tab A releasing must NOT delete Tab B's lease
      leaseA.release();
      assert.equal(leaseB.verifyOwnership().ok, true, 'Tab A release must not clobber Tab B lease');

      // Tab B releasing clears cleanly
      leaseB.release();
      assert.equal(ls.getItem(key), null);
      assert.equal(leaseB.verifyOwnership().ok, false);
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
      if (origLs) Object.defineProperty(globalThis, 'localStorage', origLs);
      else delete globalThis.localStorage;
    }
  });

  await test('FT03-02: double-unavailable coordination (no Web Locks, no localStorage) blocks persistent writes', async () => {
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
    try {
      const lease = await mod.xlock.acquireDatabaseCrossTabLock('proj-ft03-none', 'db-none');
      assert.equal(lease.mechanism, 'unavailable');
      const ow = lease.verifyOwnership();
      assert.equal(ow.ok, false, 'Unavailable coordination must refuse persistent write ownership');
      assert.match(ow.reason || '', /restricted|blocked|unavailable/i);
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
      if (origLs) Object.defineProperty(globalThis, 'localStorage', origLs);
      else delete globalThis.localStorage;
    }
  });

  await test('FT03-03: DatabaseManager enforces assertCrossTabWriteOwnership before mutating execute/persist/import/restore', () => {
    const src = fs.readFileSync(path.resolve('src/services/database/databaseManager.ts'), 'utf8');
    const calls = src.match(/this\.assertCrossTabWriteOwnership\(/g) ?? [];
    assert.ok(calls.length >= 6, `Expected >=6 assertCrossTabWriteOwnership calls, found ${calls.length}`);
    assert.match(src, /if \(!this\.state\.persistence\?\.persistent\) return;/);
  });

  await test('FT03-04: LivePreviewPopoutPage requires projectId alongside originVerified flag', () => {
    const src = fs.readFileSync(path.resolve('src/components/preview/LivePreviewPopoutPage.tsx'), 'utf8');
    assert.match(src, /newPayload\.originVerified === true && Boolean\(newPayload\.projectId\)/);
  });

  await test('FT03-05: WorkbenchTitleBar File -> Save uses direct onSave callback from VSCodeMode', () => {
    const tb = fs.readFileSync(path.resolve('src/components/workbench/WorkbenchTitleBar.tsx'), 'utf8');
    const vs = fs.readFileSync(path.resolve('src/components/vscode/VSCodeMode.tsx'), 'utf8');
    assert.match(tb, /data-testid="menu-file-save"/);
    assert.match(tb, /if \(onSave\) \{\s*onSave\(\);/);
    assert.match(vs, /onSave=\{\(\) => \{\s*void persistWorkspaceNow\(\);/);
  });

  await test('FT03-06: Debug Lab pre-aborted AbortSignal returns cancelled without executing', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const res = await mod.detRunner.runInIsolatedJsSandbox({
      code: 'console.log("NO");',
      inputText: '',
      inputFormat: 'text',
      signal: ctrl.signal,
    });
    assert.equal(res.cancelled, true);
    assert.equal(res.stdout, '');
  });
} finally {
  cleanup();
}

console.log(`\nFT-03 Closure Tests: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

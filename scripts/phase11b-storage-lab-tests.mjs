/**
 * Phase 11B.2 Unit & Security Tests — Browser Storage State Lab (Issue #69 / F-P11B-02).
 *
 * Verifies:
 * - Accurate capability matrix (`localStorage`, `sessionStorage`, `cookies` SIMULATED;
 *   `indexedDB`, `cacheStorage` UNAVAILABLE under opaque sandbox).
 * - Full CRUD (add, edit, remove, list, clear scoped collection).
 * - Validation: empty keys, duplicates, oversized keys/values, control chars,
 *   dangerous object keys (`__proto__`, `constructor`, `prototype`), invalid JSON.
 * - Normal-project isolation (NORMAL-A vs NORMAL-B) & unrelated app storage untouched.
 * - Guest-session isolation: zero localStorage writes, wiped via `clearGuestStorageLab`.
 * - Export/import round-trip, malformed JSON, bad schemaVersion, mismatched storageKind,
 *   dangerous key rejection, duplicate strategies (`skip` vs `overwrite`).
 * - Quota error handling without throwing or mutating existing data.
 *
 * Run with: node scripts/phase11b-storage-lab-tests.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

class MemoryStorage {
  constructor() {
    this.map = new Map();
    this.throwQuota = false;
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    if (this.throwQuota) {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    throw new Error('localStorage.clear() MUST NEVER be called by Storage State Lab!');
  }
}

const memLocal = new MemoryStorage();
globalThis.localStorage = memLocal;
globalThis.window = { localStorage: memLocal };

// Seed unrelated app storage to prove scoped operations never touch it.
memLocal.setItem('gbcoder_theme', 'dark');
memLocal.setItem('gb-coder-active-project-id', 'normal-a');
memLocal.setItem('unrelated_user_key', 'KEEP_ME_SAFE');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-p11b2-'));
const outfile = path.join(tmpDir, 'bundle.mjs');
await esbuild.build({
  entryPoints: [path.resolve('src/services/storageLab/storageStateLabStore.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
});
const lab = await import(pathToFileURL(outfile).href);

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\nPhase 11B.2 — Browser Storage State Lab Unit Tests\n');

try {
  await test('LAB-U1: Capability matrix reports simulated vs unavailable honestly', () => {
    assert.equal(lab.getLabCapability('localStorage').simulated, true);
    assert.equal(lab.getLabCapability('sessionStorage').simulated, true);
    assert.equal(lab.getLabCapability('cookies').simulated, true);
    assert.equal(lab.getLabCapability('indexedDB').mode, 'unavailable');
    assert.equal(lab.getLabCapability('cacheStorage').mode, 'unavailable');
    assert.equal(lab.getLabCapability('indexedDB').simulated, false);
    assert.equal(lab.getLabCapability('cacheStorage').simulated, false);
  });

  await test('LAB-U2: CRUD for simulated localStorage (project-scoped)', () => {
    const r1 = lab.addLabEntry('proj-a', 'localStorage', { key: 'lang', value: 'en', format: 'text' });
    assert.equal(r1.ok, true);
    const r2 = lab.addLabEntry('proj-a', 'localStorage', { key: 'prefs', value: '{"font":14}', format: 'json' });
    assert.equal(r2.ok, true);
    const r3 = lab.addLabEntry('proj-a', 'localStorage', { key: 'unicode_note', value: '日本語 / café / Ω', format: 'text' });
    assert.equal(r3.ok, true);

    const upd = lab.updateLabEntry('proj-a', 'localStorage', 'lang', { value: 'fr', format: 'text' });
    assert.equal(upd.ok, true);
    assert.equal(lab.listLabEntries('proj-a', 'localStorage').entries.find((e) => e.key === 'lang')?.value, 'fr');

    const rem = lab.removeLabEntry('proj-a', 'localStorage', 'unicode_note');
    assert.equal(rem.ok, true);
    assert.equal(lab.listLabEntries('proj-a', 'localStorage').entries.length, 2);
  });

  await test('LAB-U3: Validation rejects empty, duplicate, dangerous, control-char, oversized, and bad JSON entries', () => {
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: '   ', value: 'x', format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'lang', value: 'dup', format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: '__proto__', value: '{}', format: 'json' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'constructor', value: 'x', format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'prototype', value: 'x', format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'bad\nkey', value: 'x', format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'k'.repeat(129), value: 'x', format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'huge', value: 'v'.repeat(16 * 1024 + 1), format: 'text' }).ok, false);
    assert.equal(lab.addLabEntry('proj-a', 'localStorage', { key: 'badjson', value: '{nope}', format: 'json' }).ok, false);
  });

  await test('LAB-U4: Project isolation & scoped reset preserve unrelated projects and app storage', () => {
    lab.addLabEntry('proj-b', 'localStorage', { key: 'only_b', value: 'B_VAL', format: 'text' });
    assert.equal(lab.listLabEntries('proj-a', 'localStorage').entries.some((e) => e.key === 'only_b'), false);

    const cleared = lab.clearLabCollection('proj-a', 'localStorage');
    assert.equal(cleared.ok, true);
    assert.equal(lab.listLabEntries('proj-a', 'localStorage').entries.length, 0);
    assert.equal(lab.listLabEntries('proj-b', 'localStorage').entries.length, 1);
    assert.equal(memLocal.getItem('gbcoder_theme'), 'dark');
    assert.equal(memLocal.getItem('gb-coder-active-project-id'), 'normal-a');
    assert.equal(memLocal.getItem('unrelated_user_key'), 'KEEP_ME_SAFE');
  });

  await test('LAB-U5: Simulated sessionStorage and cookies behave properly', () => {
    const lsBefore = new Map(memLocal.map);
    lab.addLabEntry('proj-b', 'sessionStorage', { key: 'tab_tok', value: 'temp1', format: 'text' });
    assert.deepEqual(memLocal.map, lsBefore, 'Simulated sessionStorage must stay in tab memory only');

    lab.addLabEntry('proj-b', 'cookies', {
      key: 'sess_c',
      value: 'abc',
      format: 'text',
      cookiePath: '/demo',
      cookiePersistent: false,
    });
    lab.addLabEntry('proj-b', 'cookies', {
      key: 'pref_c',
      value: 'compact',
      format: 'text',
      cookiePath: '/',
      cookiePersistent: true,
    });
    const cookies = lab.listLabEntries('proj-b', 'cookies').entries;
    assert.equal(cookies.length, 2);
    assert.ok(!memLocal.getItem(`${lab.STORAGE_LAB_KEY_PREFIX}proj-b`).includes('sess_c'), 'Session cookie must not persist in localStorage');
  });

  await test('LAB-U6: Guest session lab stays strictly in memory and cleans cleanly', () => {
    const guestId = 'guest-proj-test123';
    const lsBefore = new Map(memLocal.map);
    lab.addLabEntry(guestId, 'localStorage', { key: 'guest_k', value: 'guest_v', format: 'text' });
    lab.addLabEntry(guestId, 'cookies', { key: 'guest_c', value: 'cv', format: 'text' });
    assert.deepEqual(memLocal.map, lsBefore, 'Guest lab must NEVER write to localStorage');
    assert.equal(lab.listLabEntries(guestId, 'localStorage').entries.length, 1);
    lab.clearGuestStorageLab(guestId);
    assert.equal(lab.listLabEntries(guestId, 'localStorage').entries.length, 0);
    assert.equal(lab.listLabEntries(guestId, 'cookies').entries.length, 0);
  });

  await test('LAB-U7: Export/import round-trip, conflict strategies, and malformed rejection', () => {
    const exported = lab.exportLabStateJson('proj-b', 'NORMAL-B', 'localStorage');
    const parsed = JSON.parse(exported);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.simulated, true);
    assert.equal(parsed.storageKind, 'localStorage');

    // Reject malformed, wrong version, wrong kind, dangerous key
    assert.equal(lab.importLabStateJson('proj-a', 'localStorage', '{broken').ok, false);
    assert.equal(lab.importLabStateJson('proj-a', 'localStorage', JSON.stringify({ ...parsed, schemaVersion: 99 })).ok, false);
    assert.equal(lab.importLabStateJson('proj-a', 'cookies', exported).ok, false);
    assert.equal(
      lab.importLabStateJson('proj-a', 'localStorage', '{"schemaVersion":1,"storageKind":"localStorage","entries":[{"key":"safe","value":"1","format":"text"}],"__proto__":{"polluted":true}}').ok,
      false,
    );

    // Valid import + skip vs overwrite
    const imp1 = lab.importLabStateJson('proj-a', 'localStorage', exported, 'skip');
    assert.equal(imp1.ok, true);
    assert.equal(imp1.addedCount, 1);
    const modified = JSON.stringify({
      ...parsed,
      entries: [{ key: 'only_b', value: 'NEW_VAL', format: 'text', updatedAt: Date.now() }],
    });
    const impSkip = lab.importLabStateJson('proj-a', 'localStorage', modified, 'skip');
    assert.equal(impSkip.skippedCount, 1);
    assert.equal(lab.listLabEntries('proj-a', 'localStorage').entries.find((e) => e.key === 'only_b')?.value, 'B_VAL');

    const impOverwrite = lab.importLabStateJson('proj-a', 'localStorage', modified, 'overwrite');
    assert.equal(impOverwrite.overwrittenCount, 1);
    assert.equal(lab.listLabEntries('proj-a', 'localStorage').entries.find((e) => e.key === 'only_b')?.value, 'NEW_VAL');
  });

  await test('LAB-U8: Corrupted persisted data and quota errors fail gracefully', () => {
    memLocal.setItem(`${lab.STORAGE_LAB_KEY_PREFIX}proj-corrupt`, '{not-json');
    const loaded = lab.listLabEntries('proj-corrupt', 'localStorage');
    assert.deepEqual(loaded.entries, []);
    assert.ok(loaded.warning);

    memLocal.throwQuota = true;
    const quotaRes = lab.addLabEntry('proj-a', 'localStorage', { key: 'quota_test', value: 'v', format: 'text' });
    memLocal.throwQuota = false;
    assert.equal(quotaRes.ok, false);
    assert.equal(quotaRes.quotaExceeded, true);
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nPhase 11B.2 Storage Lab Tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

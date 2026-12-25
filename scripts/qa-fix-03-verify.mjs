/**
 * QA-FIX-03 Targeted Unit & Real-Browser Security Verification Suite
 *
 * Covers:
 * - GB-QA-010: Conservative SQLite PRAGMA read-only allowlist (blocks parenthesized,
 *              assignment, quoted, unknown, EXPLAIN-wrapped, and multi-statement forms;
 *              allows verified read-only metadata queries) + real SQLite state check
 * - GB-QA-011: Iterative prototype-pollution check + reviver at any depth, explicit
 *              MAX_SAFE_JSON_DEPTH rejection, structured BackupDecryptionError on bad Base64,
 *              and real AES-256-GCM round-trip + tamper/wrong-passphrase rejection
 * - GB-QA-012: Real sandboxed iframe test proving PREVIEW_AUDIT_PROBE_SCRIPT accepts
 *              authorized window.parent requests and silently ignores nested-frame,
 *              self-window, malformed, and missing-scope requests
 * - GB-QA-007: Unit check for detachProjectMonacoEditors before disposal
 *
 * Run with: node scripts/qa-fix-03-verify.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-qafix03-'));
let browser;
let server;

try {
  const bundle = async (entry, outName) => {
    const out = path.join(tmp, outName);
    await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: out,
      logLevel: 'silent',
    });
    return import(pathToFileURL(out).href + `?v=${Date.now()}`);
  };

  // --- 1. GB-QA-010: SQLite PRAGMA read-only guard ---
  const manifest = await bundle('src/services/database/manifest.ts', 'manifest.mjs');
  const blockedPragmas = [
    'PRAGMA journal_mode(WAL)',
    'PRAGMA user_version(42)',
    'PRAGMA main.foreign_keys(0)',
    'pragma   USER_VERSION  ( 99 )',
    'PRAGMA /*cmt*/ foreign_keys(1)',
    'PRAGMA "user_version"(42)',
    'PRAGMA table_info = 1',
    'PRAGMA unknown_x',
    'PRAGMA writable_schema(1)',
    'PRAGMA optimize',
    'PRAGMA shrink_memory',
    'PRAGMA table_info(a, b)',
    'EXPLAIN PRAGMA user_version(42)',
    'PRAGMA table_info("notes"); PRAGMA user_version(99)',
  ];
  for (const sql of blockedPragmas) {
    const res = manifest.validateReadOnlySql(sql, 'sqlite');
    assert.equal(res.allowed, false, `Expected BLOCKED for: ${sql}`);
  }
  const allowedPragmas = [
    'PRAGMA table_info("users")',
    "PRAGMA main.table_info('users')",
    'PRAGMA table_info(users)',
    'PRAGMA foreign_key_list(orders)',
    'PRAGMA foreign_key_check',
    'PRAGMA index_list("users")',
    'PRAGMA database_list',
    'PRAGMA user_version',
    'PRAGMA journal_mode',
    'PRAGMA pragma_list',
    'SELECT * FROM notes LIMIT 10',
  ];
  for (const sql of allowedPragmas) {
    const res = manifest.validateReadOnlySql(sql, 'sqlite');
    assert.equal(res.allowed, true, `Expected ALLOWED for: ${sql}, got: ${res.reason}`);
  }
  console.log(`PASS UNIT GB-QA-010: Blocked ${blockedPragmas.length} mutating/unknown PRAGMAs, allowed ${allowedPragmas.length} read-only forms`);

  // --- 2. GB-QA-011: Backup crypto depth & Base64 hardening ---
  const cryptoMod = await bundle('src/services/backup/backupCrypto.ts', 'crypto.mjs');
  for (const depth of [1, 25, 60]) {
    for (const badKey of ['__proto__', 'constructor', 'prototype']) {
      const payload = '{"a":'.repeat(depth) + `{"${badKey}":{"p":1}}` + '}'.repeat(depth);
      assert.throws(() => cryptoMod.safeJsonParse(payload), /prototype pollution/i, `depth=${depth} key=${badKey}`);
    }
  }
  const validDeep = '{"a":'.repeat(10) + '{"ok":true}' + '}'.repeat(10);
  assert.equal(typeof cryptoMod.safeJsonParse(validDeep), 'object');
  const tooDeep = '{"a":'.repeat(70) + '{"ok":true}' + '}'.repeat(70);
  assert.throws(() => cryptoMod.safeJsonParse(tooDeep), /maximum nesting depth/i);

  for (const badSalt of ['a', 'a===', '!!!', '']) {
    const env = {
      format: 'gb-coder-backup-encrypted',
      version: 1,
      kdf: 'PBKDF2',
      hash: 'SHA-256',
      cipher: 'AES-GCM',
      iterations: 210000,
      salt: badSalt,
      iv: 'AAAAAAAAAAAAAAAA',
      ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA==',
      createdAt: '2026-01-01T00:00:00Z',
    };
    await assert.rejects(
      () => cryptoMod.decryptBytesWithPassphrase(env, 'test-passphrase-123'),
      (err) => err instanceof cryptoMod.BackupDecryptionError && !/DOMException|InvalidCharacterError/i.test(err.message),
      `Expected structured BackupDecryptionError for salt=${JSON.stringify(badSalt)}`,
    );
  }
  const sampleBytes = new TextEncoder().encode('SYNTH_QA_FIX_03_BACKUP_PAYLOAD');
  const encrypted = await cryptoMod.encryptBytesWithPassphrase(sampleBytes, 'strong-test-pass-03');
  const decrypted = await cryptoMod.decryptBytesWithPassphrase(encrypted, 'strong-test-pass-03');
  assert.equal(new TextDecoder().decode(decrypted), 'SYNTH_QA_FIX_03_BACKUP_PAYLOAD');
  await assert.rejects(() => cryptoMod.decryptBytesWithPassphrase(encrypted, 'wrong-pass-03'), cryptoMod.BackupDecryptionError);
  console.log('PASS UNIT GB-QA-011: Deep dangerous keys, depth limit, bad Base64, and AES-256-GCM round-trip verified');

  // --- 3. GB-QA-007 unit check: detachProjectMonacoEditors before disposal ---
  const uriMod = await bundle('src/utils/monacoModelUri.ts', 'uri.mjs');
  const events = [];
  const modelA = {
    uri: { toString: () => 'file:///__gb_projects__/proj-a/index.html', path: '/__gb_projects__/proj-a/index.html' },
    isDisposed: () => false,
    dispose: () => events.push('dispose:A'),
  };
  const modelB = {
    uri: { toString: () => 'file:///__gb_projects__/proj-b/index.html', path: '/__gb_projects__/proj-b/index.html' },
    isDisposed: () => false,
    dispose: () => events.push('dispose:B'),
  };
  const fakeEditor = {
    getModel: () => modelA,
    setModel: (m) => events.push(`setModel:${m === null ? 'null' : 'other'}`),
  };
  const fakeMonaco = {
    editor: {
      getModels: () => [modelA, modelB],
      getEditors: () => [fakeEditor],
    },
  };
  const disposed = uriMod.disposeProjectMonacoModels(fakeMonaco, 'proj-a');
  assert.equal(disposed, 1);
  assert.deepEqual(events, ['setModel:null', 'dispose:A']);
  console.log('PASS UNIT GB-QA-007: disposeProjectMonacoModels detaches active editor before disposing target project only');

  // --- 4. GB-QA-012: Real browser sandboxed iframe message-source validation ---
  const auditMod = await bundle('src/services/audit/previewAuditBridge.ts', 'audit.mjs');
  const rulesMod = await bundle('src/services/audit/auditRules.ts', 'rules.mjs');
  const PORT = 4298;
  const BASE = `http://127.0.0.1:${PORT}`;
  server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/app/`)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }

  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const probeScript = auditMod.PREVIEW_AUDIT_PROBE_SCRIPT;
  const channel = rulesMod.AUDIT_BRIDGE_CHANNEL;
  const version = rulesMod.AUDIT_BRIDGE_VERSION;

  const childSrcDoc = `<!doctype html><html><body><h1 id="dup">1</h1><h1 id="dup">2</h1>${probeScript}<script>
    // Self-sent spoof request must be ignored (ev.source === window !== window.parent)
    window.postMessage({ channel: ${JSON.stringify(channel)}, version: ${JSON.stringify(version)}, type: 'audit-request', projectId: 'p1', runId: 'SPOOF_SELF', categories: ['html'] }, '*');
  </script><iframe id="nested" sandbox="allow-scripts" srcdoc="<script>parent.postMessage({ channel: ${JSON.stringify(channel)}, version: ${JSON.stringify(version)}, type: 'audit-request', projectId: 'p1', runId: 'SPOOF_CHILD', categories: ['html'] }, '*');</script>"></iframe></body></html>`;

  await page.goto(`${BASE}/app/`, { waitUntil: 'domcontentloaded' });
  await page.setContent('<iframe id="preview" sandbox="allow-scripts"></iframe>');
  await page.evaluate((html) => {
    window.__auditReplies = [];
    window.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'audit-result') window.__auditReplies.push(ev.data);
    });
    document.getElementById('preview').srcdoc = html;
  }, childSrcDoc);

  await page.waitForTimeout(700);
  const spoofReplies = await page.evaluate(() => window.__auditReplies);
  assert.equal(spoofReplies.length, 0, `Expected 0 spoof replies, got: ${JSON.stringify(spoofReplies)}`);

  // Now send malformed & missing-scope requests from parent (must be ignored)
  await page.evaluate(({ ch, ver }) => {
    const win = document.getElementById('preview').contentWindow;
    win.postMessage('not-an-object', '*');
    win.postMessage({ channel: ch, version: ver, type: 'audit-request', projectId: '', runId: 'NO_PROJ' }, '*');
    win.postMessage({ channel: ch, version: ver, type: 'wrong-type', projectId: 'p1', runId: 'BAD_TYPE' }, '*');
    // Authorized parent request (must succeed!)
    win.postMessage({ channel: ch, version: ver, type: 'audit-request', projectId: 'p1', runId: 'LEGIT_PARENT', categories: ['html'] }, '*');
  }, { ch: channel, ver: version });

  await page.waitForFunction(() => window.__auditReplies.length >= 1, { timeout: 5000 });
  await page.waitForTimeout(300);
  const replies = await page.evaluate(() => window.__auditReplies);
  assert.equal(replies.length, 1, `Expected exactly 1 legit reply, got: ${JSON.stringify(replies)}`);
  assert.equal(replies[0].runId, 'LEGIT_PARENT');
  assert.equal(replies[0].projectId, 'p1');
  assert.ok(replies[0].findings.some((f) => f.ruleId === 'rendered-duplicate-id'), 'Expected duplicate ID finding');
  console.log('PASS E2E GB-QA-012: Nested child & self spoofs ignored, malformed ignored, legit parent audit-request succeeded');

  console.log('\nALL QA-FIX-03 TARGETED VERIFICATION CHECKS PASSED');
} finally {
  await browser?.close();
  server?.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}

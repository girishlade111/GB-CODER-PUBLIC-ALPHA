import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { services as harnessServices, cleanup as harnessCleanup } from './audit-harness.mjs';

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase02-'));
await build({
  stdin: {
    contents: `
      export * from './src/services/storagePersistenceService.ts';
      export * from './src/services/shareExportService.ts';
      export * from './src/services/shareLinkService.ts';
      export * from './src/services/pwaUpdateService.ts';
      export * from './src/types/files.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  external: ['jszip'],
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);

const {
  DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT,
  STORAGE_PERSIST_CHECKED_KEY,
  getStorageEstimate,
  getStoragePersistenceStatus,
  isNearStorageQuota,
  isPersistenceSupported,
  requestStoragePersistence,
  COMPRESSED_SHARE_PREFIX,
  MAX_DECOMPRESSED_SHARE_BYTES,
  MAX_ENCODED_SHARE_LENGTH,
  MAX_SHARE_URL_LENGTH,
  buildShareLink,
  buildShareLinkAsync,
  createPlainProject,
  decodeSharePayloadAsync,
  decodeUtf8Base64,
  encodeSharePayloadAsync,
  encodeUtf8Base64,
  isCompressionStreamSupported,
  projectToTriple,
  readLegacyShareCodeAsync,
  readShareLink,
  readShareLinkAsync,
  applyPwaUpdate,
  postponePwaUpdate,
  getPwaUpdateState,
} = mod;

const {
  BackupDecryptionError,
  BackupPassphraseRequiredError,
  createProject,
  deleteProject,
  decryptBytesWithPassphrase,
  encryptBytesWithPassphrase,
  executeRestorePlan,
  exportAllProjects,
  analyzeBackupArchive,
  isEncryptedBackupEnvelope,
  listProjects,
  readProjectFiles,
} = harnessServices;

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

try {
  // ---------------------------------------------------------------------------
  // Issue #132: Storage persistence session throttling, force retry, legacy flag
  // ---------------------------------------------------------------------------
  await test('#132 initial request calls persist(), declines, session-throttles, and allows force retry', async () => {
    let persistCalls = 0;
    let granted = false;
    const origNav = globalThis.navigator;
    const origLocal = globalThis.localStorage;
    const origSession = globalThis.sessionStorage;

    const ls = makeMemoryStorage();
    const ss = makeMemoryStorage();
    ls.setItem(STORAGE_PERSIST_CHECKED_KEY, 'true');

    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: ss, configurable: true });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        storage: {
          persisted: async () => granted,
          persist: async () => {
            persistCalls += 1;
            return granted;
          },
          estimate: async () => ({ usage: 850, quota: 1000 }),
        },
      },
      configurable: true,
    });

    try {
      assert.equal(isPersistenceSupported(), true);

      const first = await requestStoragePersistence();
      assert.equal(first.persisted, false);
      assert.equal(first.supported, true);
      assert.equal(persistCalls, 1);
      assert.equal(ls.getItem(STORAGE_PERSIST_CHECKED_KEY), null);
      assert.equal(ss.getItem(STORAGE_PERSIST_CHECKED_KEY), 'true');

      const second = await requestStoragePersistence();
      assert.equal(second.throttled, true);
      assert.equal(persistCalls, 1);

      // Explicit user retry with { force: true } bypasses session throttle while still denied.
      const retryDenied = await requestStoragePersistence({ force: true });
      assert.equal(retryDenied.persisted, false);
      assert.equal(persistCalls, 2);

      // Once granted, persisted() short-circuits cleanly without calling persist() again.
      granted = true;
      const already = await requestStoragePersistence({ force: true });
      assert.equal(already.persisted, true);
      assert.equal(persistCalls, 2);

      const est = await getStorageEstimate();
      assert.equal(est?.isEstimate, true);
      assert.equal(isNearStorageQuota(est, DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT), true);
      const status = await getStoragePersistenceStatus();
      assert.equal(status.isNearQuota, true);
      assert.match(status.warning || '', /85\.0%/);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
      Object.defineProperty(globalThis, 'localStorage', { value: origLocal, configurable: true });
      Object.defineProperty(globalThis, 'sessionStorage', { value: origSession, configurable: true });
    }
  });

  await test('#132 unsupported StorageManager degrades gracefully', async () => {
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    try {
      assert.equal(isPersistenceSupported(), false);
      const res = await requestStoragePersistence({ force: true });
      assert.equal(res.supported, false);
      assert.equal(res.persisted, false);
      assert.match(res.reason || '', /not supported/i);
      assert.equal(await getStorageEstimate(), null);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: origNav, configurable: true });
    }
  });

  // ---------------------------------------------------------------------------
  // Issue #134: Share link compression, Unicode, legacy fallback, safety caps
  // ---------------------------------------------------------------------------
  await test('#134 compressed round-trip shrinks normal code & preserves exact content', async () => {
    assert.equal(isCompressionStreamSupported(), true);
    const project = createPlainProject(
      '<section class="card">'.repeat(60) + '</section>'.repeat(60),
      '.card { display: flex; gap: 1rem; padding: 1rem; }'.repeat(50),
      'console.log("hello gb coder");'.repeat(50),
    );
    const result = await buildShareLinkAsync(project, 'https://example.test/app/');
    assert.equal(result.ok, true);
    assert.equal(result.encoding, 'deflate-raw-base64url');
    assert.ok(result.url.includes(`#project=${COMPRESSED_SHARE_PREFIX}`));
    assert.ok(result.url.length <= MAX_SHARE_URL_LENGTH);

    // Sync builder fails or is larger than compressed link
    const syncUncompressed = encodeUtf8Base64(JSON.stringify({ v: 1, t: 'plain', h: projectToTriple(project).html, c: projectToTriple(project).css, j: projectToTriple(project).javascript }));
    assert.ok(result.url.length < syncUncompressed.length);

    const hash = new URL(result.url).hash;
    // Sync reader returns null for z1. without throwing
    assert.equal(readShareLink(hash), null);
    // Async reader restores exact content
    const restored = await readShareLinkAsync(hash);
    assert.ok(restored);
    assert.deepEqual(projectToTriple(restored), projectToTriple(project));
  });

  await test('#134 Unicode round-trip (Marathi, Hindi, emoji) works in compressed & legacy formats', async () => {
    const project = createPlainProject(
      '<h1>नमस्कार GB Coder</h1><p>मराठी चाचणी 🚀✨🔥</p>'.repeat(10),
      '/* शैली */ body { font-family: sans-serif; }',
      'const msg = "हिंदी और मराठी 🎉";',
    );
    const comp = await buildShareLinkAsync(project, 'https://example.test/app/');
    assert.equal(comp.ok, true);
    const restoredComp = await readShareLinkAsync(new URL(comp.url).hash);
    assert.ok(restoredComp);
    assert.deepEqual(projectToTriple(restoredComp), projectToTriple(project));

    // Legacy uncompressed link compatibility
    const legacy = buildShareLink(project, 'https://example.test/app/');
    assert.equal(legacy.ok, true);
    assert.equal(legacy.encoding, 'base64url-utf8');
    const legacyHash = new URL(legacy.url).hash;
    assert.deepEqual(projectToTriple(readShareLink(legacyHash)), projectToTriple(project));
    assert.deepEqual(projectToTriple(await readShareLinkAsync(legacyHash)), projectToTriple(project));

    // Legacy ?code= helper
    const legacyQuery = encodeUtf8Base64(JSON.stringify({ html: '<p>मराठी</p>', css: '', javascript: '', externalLibraries: [], timestamp: 1, version: '1.0.0' }));
    assert.equal(decodeUtf8Base64(legacyQuery).includes('मराठी'), true);
    const qRestored = await readLegacyShareCodeAsync(legacyQuery);
    assert.equal(projectToTriple(qRestored).html, '<p>मराठी</p>');
  });

  await test('#134 blocks secrets and oversized projects with export guidance', async () => {
    const secretProject = createPlainProject('<p>ok</p>', '', 'const token = "ghp_123456789012345678901234567890123456";');
    const secRes = await buildShareLinkAsync(secretProject, 'https://example.test/app/');
    assert.equal(secRes.ok, false);
    assert.equal(secRes.reason, 'secret-detected');

    // High-entropy pseudo-random content stays large even after deflate
    let noisy = '';
    for (let i = 0; i < 12000; i++) {
      noisy += String.fromCharCode(33 + ((i * 73 + (i * i) % 97) % 90));
    }
    const hugeProject = createPlainProject('', '', noisy);
    const hugeRes = await buildShareLinkAsync(hugeProject, 'https://example.test/app/');
    assert.equal(hugeRes.ok, false);
    assert.equal(hugeRes.reason, 'too-large');
    assert.match(hugeRes.message, /ZIP|HTML/i);
  });

  await test('#134 falls back to uncompressed UTF-8 Base64url when CompressionStream is unavailable', async () => {
    const origCS = globalThis.CompressionStream;
    const origDS = globalThis.DecompressionStream;
    Object.defineProperty(globalThis, 'CompressionStream', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined, configurable: true });
    try {
      const sample = JSON.stringify({ v: 1, t: 'plain', h: '<p>hi</p>', c: '', j: '' });
      const enc = await encodeSharePayloadAsync(sample);
      assert.equal(enc.encoding, 'base64url-utf8');
      assert.equal(enc.encoded.startsWith(COMPRESSED_SHARE_PREFIX), false);
      assert.equal(await decodeSharePayloadAsync(enc.encoded), sample);
      await assert.rejects(() => decodeSharePayloadAsync(`${COMPRESSED_SHARE_PREFIX}abc`), /DecompressionStream unavailable/i);
    } finally {
      Object.defineProperty(globalThis, 'CompressionStream', { value: origCS, configurable: true });
      Object.defineProperty(globalThis, 'DecompressionStream', { value: origDS, configurable: true });
    }
  });

  await test('#134 rejects oversized, malformed, and decompression-bomb payloads', async () => {
    await assert.rejects(() => decodeSharePayloadAsync(''), /empty or exceeds/i);
    await assert.rejects(() => decodeSharePayloadAsync('a'.repeat(MAX_ENCODED_SHARE_LENGTH + 1)), /exceeds/i);
    await assert.rejects(() => decodeSharePayloadAsync('!!!not-base64!!!'), /malformed/i);
    await assert.rejects(() => decodeSharePayloadAsync(`${COMPRESSED_SHARE_PREFIX}notValidZlib`));

    const bombPlain = new Uint8Array(MAX_DECOMPRESSED_SHARE_BYTES + 4096);
    const cs = new CompressionStream('deflate-raw');
    const writer = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    const writeP = writer.write(bombPlain).then(() => writer.close());
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    await writeP;
    const total = chunks.reduce((s, c) => s + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
    const bombEncoded = `${COMPRESSED_SHARE_PREFIX}${Buffer.from(merged).toString('base64url')}`;
    assert.ok(bombEncoded.length < MAX_ENCODED_SHARE_LENGTH);
    await assert.rejects(() => decodeSharePayloadAsync(bombEncoded), /maximum size limit/i);
  });

  // ---------------------------------------------------------------------------
  // Issue #158: Encrypted Backup End-to-End (Export -> Analyze -> Restore)
  // ---------------------------------------------------------------------------
  await test('#158 encrypted backup envelope crypto rejects wrong passphrase and tampering', async () => {
    const plain = new TextEncoder().encode('PK\x03\x04mock-zip-backup-payload-मराठी-🚀');
    const envelope = await encryptBytesWithPassphrase(plain, 'correct-horse-battery-staple');
    assert.equal(isEncryptedBackupEnvelope(envelope), true);
    assert.ok(!JSON.stringify(envelope).includes('correct-horse-battery-staple'));
    assert.deepEqual(await decryptBytesWithPassphrase(envelope, 'correct-horse-battery-staple'), plain);
    await assert.rejects(() => decryptBytesWithPassphrase(envelope, ''), BackupPassphraseRequiredError);
    await assert.rejects(() => decryptBytesWithPassphrase(envelope, 'wrong-passphrase'), BackupDecryptionError);

    const rawCipher = Buffer.from(envelope.ciphertext, 'base64');
    rawCipher[0] ^= 0xff;
    await assert.rejects(
      () => decryptBytesWithPassphrase({ ...envelope, ciphertext: rawCipher.toString('base64') }, 'correct-horse-battery-staple'),
      BackupDecryptionError,
    );
    assert.equal(isEncryptedBackupEnvelope({ ...envelope, iterations: 1000 }), false);
  });

  await test('#158 full encrypted exportAllProjects -> analyzeBackupArchive -> executeRestorePlan round-trip', async () => {
    for (const existing of await listProjects()) {
      await deleteProject(existing.id);
    }
    const created = await createProject({
      name: 'Secret Workspace',
      editorStyle: 'plain',
      projectType: 'plain',
      files: [
        { path: 'index.html', content: '<h1>Private मराठी App</h1>', language: 'html' },
        { path: 'script.js', content: 'console.log("safe");', language: 'javascript' },
      ],
    });
    const exportRes = await exportAllProjects({ download: false, passphrase: 'strong-passphrase-123' });
    assert.equal(exportRes.success, true);
    assert.equal(exportRes.encrypted, true);
    assert.ok(exportRes.filename.endsWith('.enc.json'));

    const rawText = await exportRes.blob.text();
    assert.ok(!rawText.includes('Private मराठी App'), 'plaintext content must not appear in encrypted export');
    assert.ok(!rawText.includes('strong-passphrase-123'), 'passphrase must not appear in encrypted export');

    // Missing passphrase throws typed prompt error without touching DB
    await assert.rejects(() => analyzeBackupArchive(exportRes.blob), BackupPassphraseRequiredError);
    // Wrong passphrase fails without touching DB
    await assert.rejects(() => analyzeBackupArchive(exportRes.blob, { passphrase: 'nope-wrong-password' }), BackupDecryptionError);

    // Tampered encrypted file rejected before restore
    const env = JSON.parse(rawText);
    const bytes = Buffer.from(env.ciphertext, 'base64');
    bytes[bytes.length - 1] ^= 1;
    const tamperedBlob = new Blob([JSON.stringify({ ...env, ciphertext: bytes.toString('base64') })], { type: 'application/json' });
    await assert.rejects(() => analyzeBackupArchive(tamperedBlob, { passphrase: 'strong-passphrase-123' }), BackupDecryptionError);

    // Existing project still untouched after failed attempts
    assert.equal((await listProjects()).length, 1);

    // Correct passphrase decrypts & restores safely as a copy on ID collision
    const analysis = await analyzeBackupArchive(exportRes.blob, { passphrase: 'strong-passphrase-123' });
    assert.equal(analysis.valid, true);
    assert.equal(analysis.encrypted, true);
    assert.equal(analysis.plan.conflictsCount, 1);
    const restoreRes = await executeRestorePlan(analysis);
    assert.equal(restoreRes.success, true);
    assert.equal(restoreRes.restoredProjectCount, 1);
    const allAfter = await listProjects();
    assert.equal(allAfter.length, 2);
    const restoredFiles = await readProjectFiles(restoreRes.restoredProjects[0].id);
    assert.equal(restoredFiles.find((f) => f.path === 'index.html')?.content, '<h1>Private मराठी App</h1>');
    assert.ok((await readProjectFiles(created.id)).find((f) => f.path === 'index.html')?.content === '<h1>Private मराठी App</h1>');
  });

  await test('#158 PWA update state helpers safely handle no-op & postpone', async () => {
    postponePwaUpdate();
    assert.equal(getPwaUpdateState().postponed, true);
    const res = await applyPwaUpdate(async () => false);
    assert.equal(res.applied, false);
  });

  console.log(`\nALL ${passed} PHASE 02 UNIT TESTS PASSED`);
} finally {
  harnessCleanup();
  rmSync(outdir, { recursive: true, force: true });
}

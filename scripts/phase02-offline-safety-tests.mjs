import assert from 'node:assert/strict';
import {
  DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT,
  STORAGE_PERSIST_CHECKED_KEY,
  getStorageEstimate,
  getStoragePersistenceStatus,
  isNearStorageQuota,
  isPersistenceSupported,
  requestStoragePersistence,
} from '../src/services/storagePersistenceService.ts';
import {
  COMPRESSED_SHARE_PREFIX,
  MAX_DECOMPRESSED_SHARE_BYTES,
  MAX_ENCODED_SHARE_LENGTH,
  decodeSharePayloadAsync,
  decodeUtf8Base64,
  encodeSharePayloadAsync,
  encodeUtf8Base64,
  isCompressionStreamSupported,
} from '../src/services/shareExportService.ts';
import {
  BackupDecryptionError,
  BackupPassphraseRequiredError,
  decryptBytesWithPassphrase,
  encryptBytesWithPassphrase,
  isEncryptedBackupEnvelope,
} from '../src/services/backup/backupCrypto.ts';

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
    _map: map,
  };
}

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
  // Seed legacy permanent throttle key that previously locked users out forever.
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

    // Legacy localStorage flag must NOT block the request and gets cleaned up.
    const first = await requestStoragePersistence();
    assert.equal(first.persisted, false);
    assert.equal(first.supported, true);
    assert.equal(persistCalls, 1);
    assert.equal(ls.getItem(STORAGE_PERSIST_CHECKED_KEY), null);
    assert.equal(ss.getItem(STORAGE_PERSIST_CHECKED_KEY), 'true');

    // Second automatic call within same session is throttled (no loop).
    const second = await requestStoragePersistence();
    assert.equal(second.throttled, true);
    assert.equal(persistCalls, 1);

    // Explicit user retry with { force: true } bypasses session throttle.
    granted = true;
    const retry = await requestStoragePersistence({ force: true });
    assert.equal(retry.persisted, true);
    assert.equal(persistCalls, 2);

    // Already granted short-circuits cleanly without calling persist() again.
    const already = await requestStoragePersistence({ force: true });
    assert.equal(already.persisted, true);
    assert.equal(persistCalls, 2);

    // Quota estimate is explicitly flagged as estimate and warns at >= 80%.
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

await test('#134 compressed round-trip handles normal code and reduces size significantly', async () => {
  assert.equal(isCompressionStreamSupported(), true);
  const payload = JSON.stringify({
    v: 1,
    t: 'plain',
    h: '<section class="card">'.repeat(120) + '</section>'.repeat(120),
    c: '.card { display: flex; gap: 1rem; padding: 1rem; }'.repeat(80),
    j: 'console.log("hello gb coder");'.repeat(80),
  });
  const encoded = await encodeSharePayloadAsync(payload);
  assert.equal(encoded.encoding, 'deflate-raw-base64url');
  assert.ok(encoded.encoded.startsWith(COMPRESSED_SHARE_PREFIX));
  const uncompressedLen = encodeUtf8Base64(payload).length;
  assert.ok(encoded.encoded.length < uncompressedLen, 'compressed payload must be strictly shorter');
  const decoded = await decodeSharePayloadAsync(encoded.encoded);
  assert.equal(decoded, payload);
});

await test('#134 Unicode round-trip (Marathi, Hindi, emoji) works in compressed & legacy formats', async () => {
  const unicode = JSON.stringify({
    v: 1,
    t: 'plain',
    h: '<h1>नमस्कार GB Coder</h1><p>मराठी चाचणी 🚀✨🔥</p>'.repeat(20),
    c: '/* शैली */ body { font-family: sans-serif; }',
    j: 'const msg = "हिंदी और मराठी 🎉";',
  });
  const comp = await encodeSharePayloadAsync(unicode);
  assert.equal(await decodeSharePayloadAsync(comp.encoded), unicode);

  const legacy = encodeUtf8Base64(unicode);
  assert.equal(decodeUtf8Base64(legacy), unicode);
  assert.equal(await decodeSharePayloadAsync(legacy), unicode);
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

  // Build a valid deflate-raw stream that decompresses > MAX_DECOMPRESSED_SHARE_BYTES (decompression bomb).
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
  const bombB64Url = Buffer.from(merged).toString('base64url');
  const bombEncoded = `${COMPRESSED_SHARE_PREFIX}${bombB64Url}`;
  assert.ok(bombEncoded.length < MAX_ENCODED_SHARE_LENGTH, 'compressed bomb must be small enough to pass encoded check');
  await assert.rejects(() => decodeSharePayloadAsync(bombEncoded), /maximum size limit/i);
});

// ---------------------------------------------------------------------------
// Issue #158: Passphrase-protected encrypted backup crypto (PBKDF2 + AES-GCM)
// ---------------------------------------------------------------------------

await test('#158 encrypted backup envelope round-trips, rejects wrong passphrase and tampering', async () => {
  const plain = new TextEncoder().encode('PK\x03\x04mock-zip-backup-payload-मराठी-🚀');
  const envelope = await encryptBytesWithPassphrase(plain, 'correct-horse-battery-staple');
  assert.equal(isEncryptedBackupEnvelope(envelope), true);
  assert.equal(envelope.kdf, 'PBKDF2');
  assert.equal(envelope.cipher, 'AES-GCM');
  assert.ok(!JSON.stringify(envelope).includes('correct-horse-battery-staple'));

  // Round trip with correct passphrase
  const decrypted = await decryptBytesWithPassphrase(envelope, 'correct-horse-battery-staple');
  assert.deepEqual(decrypted, plain);

  // Missing passphrase
  await assert.rejects(
    () => decryptBytesWithPassphrase(envelope, ''),
    BackupPassphraseRequiredError,
  );

  // Wrong passphrase
  await assert.rejects(
    () => decryptBytesWithPassphrase(envelope, 'wrong-passphrase'),
    BackupDecryptionError,
  );

  // Tampered ciphertext (flip 1 byte)
  const rawCipher = Buffer.from(envelope.ciphertext, 'base64');
  rawCipher[0] ^= 0xff;
  const tampered = { ...envelope, ciphertext: rawCipher.toString('base64') };
  await assert.rejects(
    () => decryptBytesWithPassphrase(tampered, 'correct-horse-battery-staple'),
    BackupDecryptionError,
  );

  // Tampered KDF iterations below minimum
  const weak = { ...envelope, iterations: 1000 };
  assert.equal(isEncryptedBackupEnvelope(weak), false);
});

console.log(`\nALL ${passed} PHASE 02 UNIT TESTS PASSED`);

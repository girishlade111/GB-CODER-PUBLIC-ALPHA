/**
 * GB Coder — Cryptographic Integrity & Archive Security Utilities
 *
 * Provides deterministic SHA-256 calculation across browser Web Crypto and
 * Node.js test environments, together with path normalization and ZIP-slip defenses.
 */

import {
  ENCRYPTED_BACKUP_CIPHER,
  ENCRYPTED_BACKUP_FORMAT_NAME,
  ENCRYPTED_BACKUP_FORMAT_VERSION,
  ENCRYPTED_BACKUP_HASH,
  ENCRYPTED_BACKUP_ITERATIONS,
  ENCRYPTED_BACKUP_KDF,
  type EncryptedBackupEnvelope,
} from './backupTypes';

export class BackupPassphraseRequiredError extends Error {
  constructor(message = 'This backup archive is encrypted. Enter its passphrase to inspect and restore.') {
    super(message);
    this.name = 'BackupPassphraseRequiredError';
  }
}

export class BackupDecryptionError extends Error {
  constructor(message = 'Incorrect passphrase or tampered encrypted backup archive.') {
    super(message);
    this.name = 'BackupDecryptionError';
  }
}

const MIN_KDF_ITERATIONS = 100_000;
const MAX_KDF_ITERATIONS = 1_000_000;

function getWebCrypto(): Crypto {
  if (typeof globalThis === 'undefined' || !globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
    throw new Error('Web Crypto API is unavailable in this browser.');
  }
  return globalThis.crypto;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  if (typeof encoded !== 'string' || !encoded || !/^[A-Za-z0-9+/=]+$/.test(encoded)) {
    throw new BackupDecryptionError('Encrypted backup contains malformed base64 data.');
  }
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    throw new BackupDecryptionError('Encrypted backup contains malformed base64 data.');
  }
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[],
): Promise<CryptoKey> {
  const webCrypto = getWebCrypto();
  const baseKey = await webCrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return webCrypto.subtle.deriveKey(
    {
      name: ENCRYPTED_BACKUP_KDF,
      salt: toArrayBuffer(salt),
      iterations,
      hash: ENCRYPTED_BACKUP_HASH,
    },
    baseKey,
    { name: ENCRYPTED_BACKUP_CIPHER, length: 256 },
    false,
    usage,
  );
}

export function isEncryptedBackupEnvelope(value: unknown): value is EncryptedBackupEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.format === ENCRYPTED_BACKUP_FORMAT_NAME &&
    obj.version === ENCRYPTED_BACKUP_FORMAT_VERSION &&
    obj.kdf === ENCRYPTED_BACKUP_KDF &&
    obj.hash === ENCRYPTED_BACKUP_HASH &&
    obj.cipher === ENCRYPTED_BACKUP_CIPHER &&
    typeof obj.iterations === 'number' &&
    Number.isInteger(obj.iterations) &&
    obj.iterations >= MIN_KDF_ITERATIONS &&
    obj.iterations <= MAX_KDF_ITERATIONS &&
    typeof obj.salt === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.ciphertext === 'string' &&
    typeof obj.createdAt === 'string'
  );
}

/**
 * Encrypts raw backup bytes using PBKDF2-SHA256 + AES-256-GCM with fresh random salt & IV.
 * Never persists or logs the passphrase.
 */
export async function encryptBytesWithPassphrase(
  plainBytes: Uint8Array,
  passphrase: string,
  createdAtIso: string = new Date().toISOString(),
): Promise<EncryptedBackupEnvelope> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('A passphrase is required to encrypt the backup.');
  }
  const webCrypto = getWebCrypto();
  const salt = webCrypto.getRandomValues(new Uint8Array(16));
  const iv = webCrypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, ENCRYPTED_BACKUP_ITERATIONS, ['encrypt']);
  const ciphertext = await webCrypto.subtle.encrypt(
    { name: ENCRYPTED_BACKUP_CIPHER, iv: toArrayBuffer(iv) },
    key,
    toArrayBuffer(plainBytes),
  );
  return {
    format: ENCRYPTED_BACKUP_FORMAT_NAME,
    version: ENCRYPTED_BACKUP_FORMAT_VERSION,
    kdf: ENCRYPTED_BACKUP_KDF,
    hash: ENCRYPTED_BACKUP_HASH,
    iterations: ENCRYPTED_BACKUP_ITERATIONS,
    salt: bytesToBase64(salt),
    cipher: ENCRYPTED_BACKUP_CIPHER,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    createdAt: createdAtIso,
  };
}

/**
 * Decrypts a passphrase-protected backup envelope using AES-256-GCM authentication.
 * Throws `BackupDecryptionError` on wrong passphrase or any tampering.
 */
export async function decryptBytesWithPassphrase(
  envelope: EncryptedBackupEnvelope,
  passphrase: string,
): Promise<Uint8Array> {
  if (!isEncryptedBackupEnvelope(envelope)) {
    throw new BackupDecryptionError('Unsupported or malformed encrypted backup envelope.');
  }
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new BackupPassphraseRequiredError();
  }
  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  if (salt.byteLength < 16 || iv.byteLength !== 12 || ciphertext.byteLength < 16) {
    throw new BackupDecryptionError('Encrypted backup envelope metadata is invalid.');
  }
  const key = await deriveAesKey(passphrase, salt, envelope.iterations, ['decrypt']);
  try {
    const plain = await getWebCrypto().subtle.decrypt(
      { name: ENCRYPTED_BACKUP_CIPHER, iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext),
    );
    return new Uint8Array(plain);
  } catch {
    throw new BackupDecryptionError();
  }
}

/**
 * Computes a deterministic SHA-256 hex digest for given text or binary buffer.
 * Compatible with Web Crypto API (`crypto.subtle`) and Node.js `node:crypto`.
 */
export async function computeSha256(data: string | Uint8Array | ArrayBuffer): Promise<string> {
  const bytes = typeof data === 'string'
    ? new TextEncoder().encode(data)
    : data instanceof Uint8Array
      ? data
      : new Uint8Array(data);

  // 1. Browser Web Crypto API
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    const hashBuffer = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // 2. Node.js environment fallback
  if (typeof process !== 'undefined' && process.versions?.node) {
    try {
      const cryptoModule = 'node:' + 'crypto';
      const nodeCrypto = await import(/* @vite-ignore */ cryptoModule);
      return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
    } catch {
      // Fall through to error
    }
  }

  throw new Error('SHA-256 calculation failed: No Web Crypto or crypto module available.');
}

/**
 * Validates and normalizes relative paths extracted from ZIP archives.
 * Defends against ZIP-slip vulnerabilities, directory traversal, absolute paths,
 * Windows drive letters, null bytes, and prototype pollution attempts.
 *
 * @param rawPath The entry path from the archive.
 * @returns Clean normalized relative path with forward slashes, or throws Error if unsafe.
 */
export function validateAndNormalizeArchivePath(rawPath: string): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Archive entry path cannot be empty.');
  }

  // Reject null bytes, carriage returns, newlines
  if (/[\0\r\n]/.test(rawPath)) {
    throw new Error(`Archive entry contains forbidden control characters: "${rawPath}"`);
  }

  // Reject Windows drive paths (e.g. C:, D:)
  if (/^[a-zA-Z]:/.test(rawPath)) {
    throw new Error(`Archive entry contains Windows drive specifier: "${rawPath}"`);
  }

  // Convert Windows backslashes to forward slashes
  const normalized = rawPath.replace(/\\/g, '/').trim();

  // Reject absolute paths
  if (normalized.startsWith('/') || normalized.startsWith('//')) {
    throw new Error(`Archive entry cannot be an absolute path: "${rawPath}"`);
  }

  // Split into segments and inspect each segment
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error(`Archive entry resolves to empty path: "${rawPath}"`);
  }

  for (const seg of segments) {
    // Defend against directory traversal
    if (seg === '..') {
      throw new Error(`Archive entry contains directory traversal "..": "${rawPath}"`);
    }
    if (seg === '.') {
      continue;
    }
    // Defend against prototype pollution
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') {
      throw new Error(`Archive entry contains dangerous property name "${seg}": "${rawPath}"`);
    }
  }

  return segments.join('/');
}

export const MAX_SAFE_JSON_DEPTH = 64;

const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Parses JSON while rejecting prototype-pollution keys at any depth (via reviver)
 * and explicitly rejecting payloads exceeding `MAX_SAFE_JSON_DEPTH` (never silently
 * skipping deeper nested structures).
 */
export function safeJsonParse<T = unknown>(jsonStr: string): T {
  if (typeof jsonStr !== 'string') {
    throw new Error('JSON input must be a string.');
  }
  const parsed = JSON.parse(jsonStr, (key, value: unknown) => {
    if (DANGEROUS_JSON_KEYS.has(key)) {
      throw new Error('Potential prototype pollution detected in JSON payload.');
    }
    return value;
  }) as T;
  if (parsed && typeof parsed === 'object') {
    assertNoPrototypePollution(parsed);
  }
  return parsed;
}

function assertNoPrototypePollution(root: unknown): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    const { value, depth } = current;
    if (!value || typeof value !== 'object') continue;
    if (depth > MAX_SAFE_JSON_DEPTH) {
      throw new Error(`JSON payload exceeds maximum nesting depth (${MAX_SAFE_JSON_DEPTH}).`);
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      if (DANGEROUS_JSON_KEYS.has(key)) {
        throw new Error('Potential prototype pollution detected in JSON payload.');
      }
      const next = (value as Record<string, unknown>)[key];
      if (next && typeof next === 'object') {
        stack.push({ value: next, depth: depth + 1 });
      }
    }
  }
}

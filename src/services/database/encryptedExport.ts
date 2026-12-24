/**
 * Optional Encrypted Database Export & Import (Phase 09 / Issue #160).
 *
 * Reuses Phase 02 browser-native backup cryptography (`backupCrypto.ts`):
 * PBKDF2-SHA256 + AES-256-GCM. Never invents custom encryption.
 * Never stores, caches, or logs user passphrases.
 */
import {
  BackupDecryptionError,
  BackupPassphraseRequiredError,
  decryptBytesWithPassphrase,
  encryptBytesWithPassphrase,
  isEncryptedBackupEnvelope,
  safeJsonParse,
} from '../backup/backupCrypto';
import {
  ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH,
  type EncryptedBackupEnvelope,
} from '../backup/backupTypes';
import {
  DatabaseError,
  type DatabaseEngineId,
  type DatabaseExportResult,
} from './contracts';
import { computeSha256Hex, MAX_IMPORT_FILE_BYTES } from './manifest';

export const ENCRYPTED_DB_EXPORT_FORMAT = 'gb-coder-db-export-encrypted' as const;
export const ENCRYPTED_DB_EXPORT_VERSION = 1 as const;
export const MAX_ENCRYPTED_DB_EXPORT_BYTES = MAX_IMPORT_FILE_BYTES;
export const MAX_ENCRYPTED_DB_ENVELOPE_CHARS = Math.ceil(MAX_ENCRYPTED_DB_EXPORT_BYTES * 1.45) + 16_384;

export type SupportedEncryptedExportFormat = DatabaseExportResult['format'];

export interface EncryptedDatabaseExportEnvelope {
  format: typeof ENCRYPTED_DB_EXPORT_FORMAT;
  version: typeof ENCRYPTED_DB_EXPORT_VERSION;
  engineId?: DatabaseEngineId;
  exportFormat: SupportedEncryptedExportFormat;
  filename: string;
  mimeType: string;
  plainSizeBytes: number;
  plainSha256: string;
  createdAt: string;
  crypto: EncryptedBackupEnvelope;
}

export interface DecryptedDatabaseExportPayload {
  bytes: Uint8Array;
  text: string | null;
  engineId?: DatabaseEngineId;
  exportFormat: SupportedEncryptedExportFormat;
  filename: string;
  mimeType: string;
  plainSizeBytes: number;
  plainSha256: string;
}

const ALLOWED_EXPORT_FORMATS = new Set<SupportedEncryptedExportFormat>([
  'sqlite-binary',
  'sql-dump',
  'csv',
  'json',
  'parquet',
  'arrow-ipc',
]);

export function isEncryptedDatabaseExportObject(val: unknown): val is EncryptedDatabaseExportEnvelope {
  if (!val || typeof val !== 'object') return false;
  const o = val as Record<string, unknown>;
  return (
    o.format === ENCRYPTED_DB_EXPORT_FORMAT &&
    o.version === ENCRYPTED_DB_EXPORT_VERSION &&
    typeof o.exportFormat === 'string' &&
    ALLOWED_EXPORT_FORMATS.has(o.exportFormat as SupportedEncryptedExportFormat) &&
    typeof o.filename === 'string' &&
    typeof o.mimeType === 'string' &&
    typeof o.plainSizeBytes === 'number' &&
    Number.isFinite(o.plainSizeBytes) &&
    o.plainSizeBytes >= 0 &&
    typeof o.plainSha256 === 'string' &&
    o.plainSha256.length >= 32 &&
    isEncryptedBackupEnvelope(o.crypto)
  );
}

export function isEncryptedDatabaseExportText(text: string): boolean {
  if (!text || text.length > MAX_ENCRYPTED_DB_ENVELOPE_CHARS) return false;
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('{')) return false;
  if (!trimmed.includes(ENCRYPTED_DB_EXPORT_FORMAT)) return false;
  try {
    const parsed = safeJsonParse<unknown>(trimmed);
    return isEncryptedDatabaseExportObject(parsed);
  } catch {
    return false;
  }
}

export async function encryptDatabaseExport(
  exportResult: DatabaseExportResult,
  passphrase: string,
  options?: { engineId?: DatabaseEngineId },
): Promise<{
  filename: string;
  mimeType: string;
  text: string;
  sizeBytes: number;
  plainSha256: string;
}> {
  if (typeof passphrase !== 'string' || passphrase.length < ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH) {
    throw new DatabaseError(
      `Passphrase must be at least ${ENCRYPTED_BACKUP_MIN_PASSPHRASE_LENGTH} characters.`,
      'DB_POLICY_BLOCKED',
    );
  }

  const plainBytes = exportResult.bytes
    ? new Uint8Array(exportResult.bytes)
    : new TextEncoder().encode(exportResult.text ?? '');

  if (plainBytes.byteLength > MAX_ENCRYPTED_DB_EXPORT_BYTES) {
    throw new DatabaseError(
      `Database export exceeds ${MAX_ENCRYPTED_DB_EXPORT_BYTES / (1024 * 1024)} MB encrypted export limit.`,
      'DB_QUOTA_EXCEEDED',
    );
  }

  const plainSha256 = await computeSha256Hex(plainBytes);
  const createdAt = new Date().toISOString();
  const cryptoEnvelope = await encryptBytesWithPassphrase(plainBytes, passphrase, createdAt);

  const envelope: EncryptedDatabaseExportEnvelope = {
    format: ENCRYPTED_DB_EXPORT_FORMAT,
    version: ENCRYPTED_DB_EXPORT_VERSION,
    engineId: options?.engineId,
    exportFormat: exportResult.format,
    filename: exportResult.filename,
    mimeType: exportResult.mimeType,
    plainSizeBytes: plainBytes.byteLength,
    plainSha256,
    createdAt,
    crypto: cryptoEnvelope,
  };

  const text = JSON.stringify(envelope, null, 2);
  const outBytes = new TextEncoder().encode(text);
  return {
    filename: `${exportResult.filename}.gbdbenc.json`,
    mimeType: 'application/json',
    text,
    sizeBytes: outBytes.byteLength,
    plainSha256,
  };
}

export async function decryptDatabaseExport(
  envelopeText: string,
  passphrase: string,
): Promise<DecryptedDatabaseExportPayload> {
  if (typeof envelopeText !== 'string' || envelopeText.trim().length === 0) {
    throw new DatabaseError('Encrypted database export file is empty.', 'DB_CORRUPT_BACKUP');
  }
  if (envelopeText.length > MAX_ENCRYPTED_DB_ENVELOPE_CHARS) {
    throw new DatabaseError('Encrypted database export exceeds safety size limit.', 'DB_QUOTA_EXCEEDED');
  }
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new DatabaseError('Passphrase is required to decrypt this database export.', 'DB_POLICY_BLOCKED');
  }

  let parsed: unknown;
  try {
    parsed = safeJsonParse<unknown>(envelopeText);
  } catch {
    throw new DatabaseError('Encrypted database export is not valid JSON.', 'DB_CORRUPT_BACKUP');
  }

  if (!isEncryptedDatabaseExportObject(parsed)) {
    throw new DatabaseError('Unsupported or malformed encrypted database export envelope.', 'DB_CORRUPT_BACKUP');
  }

  if (parsed.plainSizeBytes > MAX_ENCRYPTED_DB_EXPORT_BYTES) {
    throw new DatabaseError('Declared plaintext size exceeds safety limit.', 'DB_QUOTA_EXCEEDED');
  }

  let plainBytes: Uint8Array;
  try {
    plainBytes = await decryptBytesWithPassphrase(parsed.crypto, passphrase);
  } catch (err) {
    if (err instanceof BackupPassphraseRequiredError) {
      throw new DatabaseError('Passphrase is required to decrypt this database export.', 'DB_POLICY_BLOCKED');
    }
    if (err instanceof BackupDecryptionError) {
      throw new DatabaseError(
        'Incorrect passphrase or tampered encrypted database export.',
        'DB_CORRUPT_BACKUP',
      );
    }
    throw new DatabaseError('Failed to decrypt database export.', 'DB_CORRUPT_BACKUP', { cause: err });
  }

  if (plainBytes.byteLength !== parsed.plainSizeBytes) {
    throw new DatabaseError(
      'Decrypted payload length mismatch; file may be corrupted or tampered.',
      'DB_CORRUPT_BACKUP',
    );
  }

  const actualSha = await computeSha256Hex(plainBytes);
  if (actualSha.toLowerCase() !== parsed.plainSha256.toLowerCase()) {
    throw new DatabaseError(
      'Decrypted database SHA-256 integrity verification failed.',
      'DB_CORRUPT_BACKUP',
    );
  }

  const isBinary =
    parsed.exportFormat === 'sqlite-binary' ||
    parsed.exportFormat === 'parquet' ||
    parsed.exportFormat === 'arrow-ipc';

  return {
    bytes: plainBytes,
    text: isBinary ? null : new TextDecoder().decode(plainBytes),
    engineId: parsed.engineId,
    exportFormat: parsed.exportFormat,
    filename: parsed.filename,
    mimeType: parsed.mimeType,
    plainSizeBytes: parsed.plainSizeBytes,
    plainSha256: parsed.plainSha256,
  };
}

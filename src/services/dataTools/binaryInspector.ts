/**
 * Binary Inspector service (#128).
 *
 * Pure bounded read-only byte inspector supporting hex + ASCII + UTF-8 decoding,
 * offset validation (rejects negative and EOF+ out-of-range reads), paginated
 * views, copy formatting, and cancellable time-bounded byte-pattern search.
 * Never executes inspected binary data.
 */

export const MAX_BINARY_INSPECT_BYTES = 8 * 1024 * 1024; // 8 MB safety bound

export interface HexRow {
  offset: number;
  offsetHex: string;
  hexBytes: string[];
  ascii: string;
}

export interface HexPageResult {
  ok: boolean;
  rows: HexRow[];
  totalBytes: number;
  pageStart: number;
  pageEnd: number;
  utf8Preview: string;
  error?: string;
}

export function decodeProjectBinaryContent(content: string, encoding?: 'utf-8' | 'base64'): Uint8Array {
  if (!content) return new Uint8Array(0);
  if (encoding === 'base64' || (content.startsWith('data:') && content.includes(';base64,'))) {
    const b64 = content.startsWith('data:') ? content.split(';base64,')[1] : content;
    const clean = b64.replace(/\s+/g, '');
    if (typeof atob === 'function') {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  return new TextEncoder().encode(content);
}

export function validateBinaryOffset(offset: number, totalBytes: number): { ok: boolean; error?: string } {
  if (!Number.isInteger(offset)) {
    return { ok: false, error: 'Offset must be a whole integer.' };
  }
  if (offset < 0) {
    return { ok: false, error: `Invalid negative offset (${offset}).` };
  }
  if (totalBytes === 0 && offset === 0) return { ok: true };
  if (offset >= totalBytes) {
    return { ok: false, error: `Offset ${offset} (0x${offset.toString(16)}) is past end-of-file (${totalBytes} bytes).` };
  }
  return { ok: true };
}

export function formatHexPage(
  bytes: Uint8Array,
  startOffset: number,
  pageSize = 256,
  bytesPerRow = 16,
): HexPageResult {
  if (bytes.byteLength > MAX_BINARY_INSPECT_BYTES) {
    return {
      ok: false,
      rows: [],
      totalBytes: bytes.byteLength,
      pageStart: 0,
      pageEnd: 0,
      utf8Preview: '',
      error: `Binary exceeds ${MAX_BINARY_INSPECT_BYTES} byte inspection cap.`,
    };
  }
  const offsetCheck = validateBinaryOffset(startOffset, bytes.byteLength);
  if (!offsetCheck.ok) {
    return {
      ok: false,
      rows: [],
      totalBytes: bytes.byteLength,
      pageStart: startOffset,
      pageEnd: startOffset,
      utf8Preview: '',
      error: offsetCheck.error,
    };
  }

  const boundedSize = Math.max(1, Math.min(4096, pageSize));
  const safeBytesPerRow = Math.max(1, Math.min(64, Math.floor(Number.isFinite(bytesPerRow) ? bytesPerRow : 16)));
  const pageEnd = Math.min(bytes.byteLength, startOffset + boundedSize);
  const rows: HexRow[] = [];

  for (let off = startOffset; off < pageEnd; off += safeBytesPerRow) {
    const end = Math.min(pageEnd, off + safeBytesPerRow);
    const hexBytes: string[] = [];
    let ascii = '';
    for (let i = off; i < end; i++) {
      const b = bytes[i];
      hexBytes.push(b.toString(16).padStart(2, '0'));
      ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
    }
    rows.push({
      offset: off,
      offsetHex: `0x${off.toString(16).padStart(8, '0')}`,
      hexBytes,
      ascii,
    });
  }

  const slice = bytes.subarray(startOffset, pageEnd);
  const utf8Preview = new TextDecoder('utf-8', { fatal: false }).decode(slice);
  return {
    ok: true,
    rows,
    totalBytes: bytes.byteLength,
    pageStart: startOffset,
    pageEnd,
    utf8Preview,
  };
}

export function parseByteSearchPattern(query: string, mode: 'hex' | 'ascii'): { ok: boolean; pattern?: Uint8Array; error?: string } {
  const trimmed = (query || '').trim();
  if (!trimmed) return { ok: false, error: 'Enter a search pattern.' };
  if (mode === 'ascii') {
    return { ok: true, pattern: new TextEncoder().encode(trimmed) };
  }
  const clean = trimmed.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
  if (!clean || clean.length % 2 !== 0) {
    return { ok: false, error: 'Hex pattern must contain an even number of hex digits (e.g. "00 61 73 6d").' };
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return { ok: true, pattern: out };
}

export interface BinarySearchResult {
  ok: boolean;
  matches: number[];
  cancelled: boolean;
  timedOut: boolean;
  truncated: boolean;
  error?: string;
}

export function searchBytePattern(
  bytes: Uint8Array,
  pattern: Uint8Array,
  options: { maxMatches?: number; timeLimitMs?: number; signal?: AbortSignal } = {},
): BinarySearchResult {
  if (pattern.length === 0 || pattern.length > bytes.length) {
    return { ok: true, matches: [], cancelled: false, timedOut: false, truncated: false };
  }
  const maxMatches = options.maxMatches ?? 100;
  const deadline = Date.now() + (options.timeLimitMs ?? 750);
  const matches: number[] = [];
  const limit = bytes.length - pattern.length;

  for (let i = 0; i <= limit; i++) {
    if ((i & 0x3fff) === 0) {
      if (options.signal?.aborted) {
        return { ok: false, matches, cancelled: true, timedOut: false, truncated: false, error: 'Binary search cancelled.' };
      }
      if (Date.now() > deadline) {
        return { ok: false, matches, cancelled: false, timedOut: true, truncated: true, error: 'Search exceeded time limit.' };
      }
    }
    let hit = true;
    for (let j = 0; j < pattern.length; j++) {
      if (bytes[i + j] !== pattern[j]) {
        hit = false;
        break;
      }
    }
    if (hit) {
      matches.push(i);
      if (matches.length >= maxMatches) {
        return { ok: true, matches, cancelled: false, timedOut: false, truncated: true };
      }
    }
  }
  return { ok: true, matches, cancelled: false, timedOut: false, truncated: false };
}

export function formatBytesSliceForCopy(
  bytes: Uint8Array,
  start: number,
  end: number,
  format: 'hex' | 'ascii' | 'c-array' | 'base64',
): string {
  const s = Math.max(0, Math.min(bytes.length, start));
  const e = Math.max(s, Math.min(bytes.length, end));
  const slice = bytes.subarray(s, e);
  if (format === 'ascii') {
    return Array.from(slice, (b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('');
  }
  if (format === 'c-array') {
    return `{ ${Array.from(slice, (b) => `0x${b.toString(16).padStart(2, '0')}`).join(', ')} }`;
  }
  if (format === 'base64') {
    let bin = '';
    for (let i = 0; i < slice.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, Array.from(slice.subarray(i, i + 0x8000)));
    }
    if (typeof btoa === 'function') return btoa(bin);
    return Buffer.from(slice).toString('base64');
  }
  return Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

export function parseOffsetInput(input: string): number {
  const raw = String(input || '').trim();
  if (!raw) return 0;
  if (/^-?0x[0-9a-f]+$/i.test(raw)) return Number.parseInt(raw, 16);
  return Number(raw);
}

export interface FileSignatureInfo {
  format: string;
  confidence: 'high' | 'medium' | 'low' | 'unknown';
  note: string;
}

export function detectFileSignature(bytes: Uint8Array): FileSignatureInfo {
  const note = 'Magic-byte heuristic only; does not validate file integrity or execute contents.';
  if (bytes.byteLength === 0) {
    return { format: 'Empty (0 bytes)', confidence: 'unknown', note };
  }
  const has = (...sig: number[]) =>
    bytes.byteLength >= sig.length && sig.every((v, idx) => bytes[idx] === v);

  if (has(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return { format: 'PNG image', confidence: 'high', note };
  }
  if (has(0x00, 0x61, 0x73, 0x6d)) {
    return { format: 'WebAssembly binary (.wasm)', confidence: 'high', note };
  }
  if (has(0x25, 0x50, 0x44, 0x46, 0x2d)) {
    return { format: 'PDF document', confidence: 'high', note };
  }
  if (has(0x50, 0x4b, 0x03, 0x04) || has(0x50, 0x4b, 0x05, 0x06) || has(0x50, 0x4b, 0x07, 0x08)) {
    return { format: 'ZIP archive (or ZIP-based container)', confidence: 'medium', note };
  }
  if (
    has(
      0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66,
      0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
    )
  ) {
    return { format: 'SQLite 3 database', confidence: 'high', note };
  }
  if (has(0x7f, 0x45, 0x4c, 0x46)) {
    return { format: 'ELF executable/shared object (inert bytes)', confidence: 'high', note };
  }
  if (has(0x4d, 0x5a)) {
    return { format: 'PE/MZ executable header (inert bytes)', confidence: 'medium', note };
  }
  if (has(0xff, 0xd8, 0xff)) {
    return { format: 'JPEG image', confidence: 'high', note };
  }
  if (has(0x47, 0x49, 0x46, 0x38)) {
    return { format: 'GIF image', confidence: 'high', note };
  }
  if (has(0x1f, 0x8b)) {
    return { format: 'GZIP compressed stream', confidence: 'medium', note };
  }
  if (has(0x50, 0x41, 0x52, 0x31)) {
    return { format: 'Apache Parquet file', confidence: 'high', note };
  }
  // Check if sample prefix decodes strictly as UTF-8 text without control bytes (other than ws).
  const sample = bytes.subarray(0, Math.min(bytes.byteLength, 512));
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(sample);
    let hasBinaryCtl = false;
    for (let i = 0; i < decoded.length; i++) {
      const code = decoded.charCodeAt(i);
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        hasBinaryCtl = true;
        break;
      }
    }
    if (!hasBinaryCtl) {
      return { format: 'UTF-8 text (heuristic)', confidence: 'low', note };
    }
  } catch {
    // Non-UTF-8 binary data
  }
  return { format: 'Unknown binary data', confidence: 'unknown', note };
}

export interface BinaryValueInterpretation {
  offset: number;
  littleEndian: boolean;
  u8: number | null;
  i8: number | null;
  u16: number | null;
  i16: number | null;
  u32: number | null;
  i32: number | null;
  f32: number | null;
  f64: number | null;
}

export function inspectValueAtOffset(
  bytes: Uint8Array,
  offset: number,
  littleEndian = true,
): BinaryValueInterpretation {
  const out: BinaryValueInterpretation = {
    offset,
    littleEndian,
    u8: null,
    i8: null,
    u16: null,
    i16: null,
    u32: null,
    i32: null,
    f32: null,
    f64: null,
  };
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.byteLength) return out;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rem = bytes.byteLength - offset;
  if (rem >= 1) {
    out.u8 = view.getUint8(offset);
    out.i8 = view.getInt8(offset);
  }
  if (rem >= 2) {
    out.u16 = view.getUint16(offset, littleEndian);
    out.i16 = view.getInt16(offset, littleEndian);
  }
  if (rem >= 4) {
    out.u32 = view.getUint32(offset, littleEndian);
    out.i32 = view.getInt32(offset, littleEndian);
    out.f32 = view.getFloat32(offset, littleEndian);
  }
  if (rem >= 8) {
    out.f64 = view.getFloat64(offset, littleEndian);
  }
  return out;
}

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[i] = c >>> 0;
  }
  return t;
})();

export function computeCrc32Hex(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export async function computeBinarySha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
    return null;
  }
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest('SHA-256', ab);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

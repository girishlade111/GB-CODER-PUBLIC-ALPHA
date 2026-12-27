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
  const pageEnd = Math.min(bytes.byteLength, startOffset + boundedSize);
  const rows: HexRow[] = [];

  for (let off = startOffset; off < pageEnd; off += bytesPerRow) {
    const end = Math.min(pageEnd, off + bytesPerRow);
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

export function formatBytesSliceForCopy(bytes: Uint8Array, start: number, end: number, format: 'hex' | 'ascii'): string {
  const s = Math.max(0, Math.min(bytes.length, start));
  const e = Math.max(s, Math.min(bytes.length, end));
  const slice = bytes.subarray(s, e);
  if (format === 'ascii') {
    return Array.from(slice, (b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('');
  }
  return Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ');
}

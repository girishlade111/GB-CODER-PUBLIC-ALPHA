/**
 * Non-Executing WebAssembly Binary Inspector (#82).
 *
 * Strictly parses raw WASM binary headers, sections, imports, exports, memory,
 * tables, and custom section metadata using bounded LEB128 decoding.
 * NEVER calls `WebAssembly.compile`, `WebAssembly.instantiate`, or any import.
 */

export const MAX_WASM_INSPECT_BYTES = 8 * 1024 * 1024;
const MAX_SECTIONS = 256;
const MAX_ENTRIES = 2000;

const SECTION_NAMES: Record<number, string> = {
  0: 'custom',
  1: 'type',
  2: 'import',
  3: 'function',
  4: 'table',
  5: 'memory',
  6: 'global',
  7: 'export',
  8: 'start',
  9: 'element',
  10: 'code',
  11: 'data',
  12: 'data_count',
};

const KIND_NAMES: Record<number, string> = {
  0: 'function',
  1: 'table',
  2: 'memory',
  3: 'global',
};

export interface WasmSectionInfo {
  id: number;
  name: string;
  customName?: string;
  offset: number;
  payloadOffset: number;
  size: number;
}

export interface WasmImportInfo {
  module: string;
  name: string;
  kind: string;
  offset: number;
}

export interface WasmExportInfo {
  name: string;
  kind: string;
  index: number;
  offset: number;
}

export interface WasmLimitsInfo {
  min: number;
  max?: number;
  offset: number;
}

export interface WasmInspectResult {
  ok: boolean;
  byteLength: number;
  version?: number;
  sections: WasmSectionInfo[];
  imports: WasmImportInfo[];
  exports: WasmExportInfo[];
  memories: WasmLimitsInfo[];
  tables: WasmLimitsInfo[];
  typeCount: number;
  functionCount: number;
  warnings: string[];
  error?: string;
}

class Reader {
  public pos: number;
  private readonly end: number;
  private readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
  }

  public remaining(): number {
    return this.end - this.pos;
  }

  public readByte(): number {
    if (this.pos >= this.end) throw new Error(`Unexpected EOF at offset 0x${this.pos.toString(16)}.`);
    return this.bytes[this.pos++];
  }

  public readU32(): number {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      const b = this.readByte();
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
    throw new Error(`Invalid LEB128 u32 encoding at offset 0x${this.pos.toString(16)}.`);
  }

  public readName(): string {
    const len = this.readU32();
    if (len > this.remaining()) {
      throw new Error(`Name length ${len} exceeds section bounds at offset 0x${this.pos.toString(16)}.`);
    }
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return new TextDecoder('utf-8', { fatal: true }).decode(slice);
  }

  public readLimits(): WasmLimitsInfo {
    const offset = this.pos;
    const flag = this.readByte();
    const min = this.readU32();
    if (flag === 0x00) return { min, offset };
    if (flag === 0x01) {
      const max = this.readU32();
      return { min, max, offset };
    }
    throw new Error(`Invalid limits flag 0x${flag.toString(16)} at offset 0x${offset.toString(16)}.`);
  }
}

export function inspectWasmBinary(
  bytes: Uint8Array,
  options: { signal?: AbortSignal } = {},
): WasmInspectResult {
  const empty: WasmInspectResult = {
    ok: false,
    byteLength: bytes.byteLength,
    sections: [],
    imports: [],
    exports: [],
    memories: [],
    tables: [],
    typeCount: 0,
    functionCount: 0,
    warnings: [],
  };

  if (bytes.byteLength > MAX_WASM_INSPECT_BYTES) {
    return { ...empty, error: `WASM file exceeds ${MAX_WASM_INSPECT_BYTES} byte inspection cap.` };
  }
  if (bytes.byteLength < 8) {
    return { ...empty, error: `Truncated WASM header (${bytes.byteLength} bytes; expected at least 8).` };
  }
  if (bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    return { ...empty, error: 'Invalid WASM magic header (expected 00 61 73 6d).' };
  }
  const version = (bytes[4] | (bytes[5] << 8) | (bytes[6] << 16) | (bytes[7] << 24)) >>> 0;
  if (version !== 1) {
    return { ...empty, version, error: `Unsupported WASM binary version ${version} (expected 1).` };
  }

  const r = new Reader(bytes, 8, bytes.byteLength);
  const sections: WasmSectionInfo[] = [];
  const imports: WasmImportInfo[] = [];
  const exports: WasmExportInfo[] = [];
  const memories: WasmLimitsInfo[] = [];
  const tables: WasmLimitsInfo[] = [];
  const warnings: string[] = [];
  let typeCount = 0;
  let functionCount = 0;

  try {
    while (r.remaining() > 0) {
      if (options.signal?.aborted) {
        return { ...empty, version, sections, imports, exports, memories, tables, typeCount, functionCount, warnings, error: 'WASM inspection cancelled.' };
      }
      if (sections.length >= MAX_SECTIONS) {
        warnings.push(`Stopped after ${MAX_SECTIONS} sections.`);
        break;
      }
      const sectionOffset = r.pos;
      const id = r.readByte();
      const size = r.readU32();
      const payloadOffset = r.pos;
      if (size > r.remaining()) {
        return {
          ...empty,
          version,
          sections,
          imports,
          exports,
          memories,
          tables,
          typeCount,
          functionCount,
          warnings,
          error: `Truncated section ${SECTION_NAMES[id] ?? id} at offset 0x${sectionOffset.toString(16)}: declared ${size} bytes, only ${r.remaining()} remain.`,
        };
      }

      const sectionEnd = payloadOffset + size;
      const sr = new Reader(bytes, payloadOffset, sectionEnd);
      const secInfo: WasmSectionInfo = {
        id,
        name: SECTION_NAMES[id] ?? `unknown(${id})`,
        offset: sectionOffset,
        payloadOffset,
        size,
      };
      if (!SECTION_NAMES[id]) {
        warnings.push(`Unknown section id ${id} at offset 0x${sectionOffset.toString(16)}.`);
      }

      if (id === 0) {
        try {
          secInfo.customName = sr.readName();
        } catch {
          warnings.push(`Malformed custom section name at offset 0x${payloadOffset.toString(16)}.`);
        }
      } else if (id === 1) {
        typeCount = sr.readU32();
      } else if (id === 2) {
        const count = Math.min(MAX_ENTRIES, sr.readU32());
        for (let i = 0; i < count; i++) {
          const entryOff = sr.pos;
          const mod = sr.readName();
          const name = sr.readName();
          const kind = sr.readByte();
          imports.push({ module: mod, name, kind: KIND_NAMES[kind] ?? `kind(${kind})`, offset: entryOff });
          if (kind === 0) sr.readU32(); // typeidx
          else if (kind === 1) { sr.readByte(); sr.readLimits(); } // elemtype + limits
          else if (kind === 2) sr.readLimits();
          else if (kind === 3) { sr.readByte(); sr.readByte(); } // valtype + mut
        }
      } else if (id === 3) {
        functionCount = sr.readU32();
      } else if (id === 4) {
        const count = Math.min(MAX_ENTRIES, sr.readU32());
        for (let i = 0; i < count; i++) {
          sr.readByte(); // elemtype
          tables.push(sr.readLimits());
        }
      } else if (id === 5) {
        const count = Math.min(MAX_ENTRIES, sr.readU32());
        for (let i = 0; i < count; i++) {
          memories.push(sr.readLimits());
        }
      } else if (id === 7) {
        const count = Math.min(MAX_ENTRIES, sr.readU32());
        for (let i = 0; i < count; i++) {
          const entryOff = sr.pos;
          const name = sr.readName();
          const kind = sr.readByte();
          const index = sr.readU32();
          exports.push({ name, kind: KIND_NAMES[kind] ?? `kind(${kind})`, index, offset: entryOff });
        }
      }

      sections.push(secInfo);
      r.pos = sectionEnd;
    }

    return {
      ok: true,
      byteLength: bytes.byteLength,
      version,
      sections,
      imports,
      exports,
      memories,
      tables,
      typeCount,
      functionCount,
      warnings,
    };
  } catch (err) {
    return {
      ...empty,
      version,
      sections,
      imports,
      exports,
      memories,
      tables,
      typeCount,
      functionCount,
      warnings,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

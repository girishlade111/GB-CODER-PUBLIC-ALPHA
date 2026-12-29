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

const VALTYPE_NAMES: Record<number, string> = {
  0x7f: 'i32',
  0x7e: 'i64',
  0x7d: 'f32',
  0x7c: 'f64',
  0x7b: 'v128',
  0x70: 'funcref',
  0x6f: 'externref',
};

export interface WasmFuncTypeInfo {
  index: number;
  params: string[];
  results: string[];
  signature: string;
}

export interface WasmGlobalInfo {
  index: number;
  valType: string;
  mutable: boolean;
  offset: number;
}

export interface WasmSectionInfo {
  id: number;
  name: string;
  customName?: string;
  offset: number;
  payloadOffset: number;
  size: number;
  percentOfFile: number;
}

export interface WasmImportInfo {
  module: string;
  name: string;
  kind: string;
  offset: number;
  typeIndex?: number;
  signature?: string;
}

export interface WasmExportInfo {
  name: string;
  kind: string;
  index: number;
  offset: number;
  signature?: string;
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
  types: WasmFuncTypeInfo[];
  imports: WasmImportInfo[];
  exports: WasmExportInfo[];
  functionTypeIndices: number[];
  memories: WasmLimitsInfo[];
  tables: WasmLimitsInfo[];
  globals: WasmGlobalInfo[];
  startFunctionIndex?: number;
  typeCount: number;
  functionCount: number;
  codeCount: number;
  elementCount: number;
  dataCount: number;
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
      const byteOffset = this.pos;
      const b = this.readByte();
      if (i === 4 && (b & 0xf0) !== 0) {
        throw new Error(`Invalid LEB128 u32 overflow at offset 0x${byteOffset.toString(16)}.`);
      }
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

  public readValType(): string {
    const b = this.readByte();
    return VALTYPE_NAMES[b] ?? `type(0x${b.toString(16)})`;
  }
}

export function exportWasmMetadataJson(result: WasmInspectResult): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      nonExecutingInspection: true,
      ok: result.ok,
      byteLength: result.byteLength,
      version: result.version,
      typeCount: result.typeCount,
      functionCount: result.functionCount,
      codeCount: result.codeCount,
      elementCount: result.elementCount,
      dataCount: result.dataCount,
      startFunctionIndex: result.startFunctionIndex ?? null,
      sections: result.sections,
      types: result.types,
      imports: result.imports,
      exports: result.exports,
      memories: result.memories,
      tables: result.tables,
      globals: result.globals,
      warnings: result.warnings,
      error: result.error ?? null,
    },
    null,
    2,
  );
}

export function inspectWasmBinary(
  bytes: Uint8Array,
  options: { signal?: AbortSignal } = {},
): WasmInspectResult {
  const empty: WasmInspectResult = {
    ok: false,
    byteLength: bytes.byteLength,
    sections: [],
    types: [],
    imports: [],
    exports: [],
    functionTypeIndices: [],
    memories: [],
    tables: [],
    globals: [],
    typeCount: 0,
    functionCount: 0,
    codeCount: 0,
    elementCount: 0,
    dataCount: 0,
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
  const types: WasmFuncTypeInfo[] = [];
  const imports: WasmImportInfo[] = [];
  const exports: WasmExportInfo[] = [];
  const functionTypeIndices: number[] = [];
  const memories: WasmLimitsInfo[] = [];
  const tables: WasmLimitsInfo[] = [];
  const globals: WasmGlobalInfo[] = [];
  const warnings: string[] = [];
  let startFunctionIndex: number | undefined;
  let typeCount = 0;
  let functionCount = 0;
  let codeCount = 0;
  let elementCount = 0;
  let dataCount = 0;

  try {
    while (r.remaining() > 0) {
      if (options.signal?.aborted) {
        return {
          ...empty, version, sections, types, imports, exports, functionTypeIndices,
          memories, tables, globals, startFunctionIndex,
          typeCount, functionCount, codeCount, elementCount, dataCount, warnings,
          error: 'WASM inspection cancelled.',
        };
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
          version, sections, types, imports, exports, functionTypeIndices,
          memories, tables, globals, startFunctionIndex,
          typeCount, functionCount, codeCount, elementCount, dataCount, warnings,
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
        percentOfFile: bytes.byteLength > 0 ? Number(((size / bytes.byteLength) * 100).toFixed(1)) : 0,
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
        const rawCount = sr.readU32();
        typeCount = rawCount;
        const count = Math.min(MAX_ENTRIES, rawCount);
        for (let i = 0; i < count; i++) {
          const form = sr.readByte();
          if (form !== 0x60) {
            warnings.push(`Non-function type form 0x${form.toString(16)} at type #${i}; stopped decoding remaining types.`);
            break;
          }
          const paramCount = Math.min(MAX_ENTRIES, sr.readU32());
          const params: string[] = [];
          for (let p = 0; p < paramCount; p++) params.push(sr.readValType());
          const resultCount = Math.min(MAX_ENTRIES, sr.readU32());
          const results: string[] = [];
          for (let res = 0; res < resultCount; res++) results.push(sr.readValType());
          types.push({
            index: i,
            params,
            results,
            signature: `(${params.join(', ')}) -> ${results.length === 0 ? 'void' : results.length === 1 ? results[0] : `(${results.join(', ')})`}`,
          });
        }
        if (rawCount > MAX_ENTRIES) {
          warnings.push(`Type section truncated to ${MAX_ENTRIES} of ${rawCount} entries.`);
        }
      } else if (id === 2) {
        const rawCount = sr.readU32();
        const count = Math.min(MAX_ENTRIES, rawCount);
        for (let i = 0; i < count; i++) {
          const entryOff = sr.pos;
          const mod = sr.readName();
          const name = sr.readName();
          const kind = sr.readByte();
          const info: WasmImportInfo = { module: mod, name, kind: KIND_NAMES[kind] ?? `kind(${kind})`, offset: entryOff };
          if (kind === 0) {
            const typeIdx = sr.readU32();
            info.typeIndex = typeIdx;
            if (types[typeIdx]) info.signature = types[typeIdx].signature;
          } else if (kind === 1) {
            sr.readByte();
            sr.readLimits();
          } else if (kind === 2) {
            sr.readLimits();
          } else if (kind === 3) {
            sr.readByte();
            sr.readByte();
          }
          imports.push(info);
        }
        if (rawCount > MAX_ENTRIES) {
          warnings.push(`Import section truncated to ${MAX_ENTRIES} of ${rawCount} entries.`);
        }
      } else if (id === 3) {
        const rawCount = sr.readU32();
        functionCount = rawCount;
        const count = Math.min(MAX_ENTRIES, rawCount);
        for (let i = 0; i < count; i++) {
          functionTypeIndices.push(sr.readU32());
        }
        if (rawCount > MAX_ENTRIES) {
          warnings.push(`Function section truncated to ${MAX_ENTRIES} of ${rawCount} entries.`);
        }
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
      } else if (id === 6) {
        const rawCount = sr.readU32();
        const count = Math.min(MAX_ENTRIES, rawCount);
        for (let i = 0; i < count; i++) {
          const entryOff = sr.pos;
          const valType = sr.readValType();
          const mut = sr.readByte();
          globals.push({ index: i, valType, mutable: mut === 1, offset: entryOff });
          // Skip init expr until end opcode (0x0b) safely within section bounds.
          while (sr.remaining() > 0) {
            if (sr.readByte() === 0x0b) break;
          }
        }
      } else if (id === 7) {
        const rawCount = sr.readU32();
        const count = Math.min(MAX_ENTRIES, rawCount);
        const importedFuncCount = imports.filter((im) => im.kind === 'function').length;
        for (let i = 0; i < count; i++) {
          const entryOff = sr.pos;
          const name = sr.readName();
          const kind = sr.readByte();
          const index = sr.readU32();
          let signature: string | undefined;
          if (kind === 0) {
            if (index < importedFuncCount) {
              const fnImports = imports.filter((im) => im.kind === 'function');
              signature = fnImports[index]?.signature;
            } else {
              const localIdx = index - importedFuncCount;
              const typeIdx = functionTypeIndices[localIdx];
              if (typeIdx !== undefined && types[typeIdx]) signature = types[typeIdx].signature;
            }
          }
          exports.push({ name, kind: KIND_NAMES[kind] ?? `kind(${kind})`, index, offset: entryOff, signature });
        }
        if (rawCount > MAX_ENTRIES) {
          warnings.push(`Export section truncated to ${MAX_ENTRIES} of ${rawCount} entries.`);
        }
      } else if (id === 8) {
        // Metadata only; never execute the start function.
        startFunctionIndex = sr.readU32();
      } else if (id === 9 && sr.remaining() > 0) {
        elementCount = sr.readU32();
      } else if (id === 10 && sr.remaining() > 0) {
        codeCount = sr.readU32();
      } else if (id === 11 && sr.remaining() > 0) {
        dataCount = sr.readU32();
      }

      sections.push(secInfo);
      r.pos = sectionEnd;
    }

    return {
      ok: true,
      byteLength: bytes.byteLength,
      version,
      sections,
      types,
      imports,
      exports,
      functionTypeIndices,
      memories,
      tables,
      globals,
      startFunctionIndex,
      typeCount,
      functionCount,
      codeCount,
      elementCount,
      dataCount,
      warnings,
    };
  } catch (err) {
    return {
      ...empty,
      version,
      sections,
      types,
      imports,
      exports,
      functionTypeIndices,
      memories,
      tables,
      globals,
      startFunctionIndex,
      typeCount,
      functionCount,
      codeCount,
      elementCount,
      dataCount,
      warnings,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

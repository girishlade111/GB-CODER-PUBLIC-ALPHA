import {
  DatabaseError,
  type DatabaseAdapter,
  type DatabaseCapabilities,
  type DatabaseColumnInfo,
  type DatabaseConstraintInfo,
  type DatabaseOpenOptions,
  type DatabasePersistenceStatus,
  type DatabaseQueryOptions,
  type DatabaseQueryResult,
  type DatabaseSchemaInfo,
  type DatabaseTableInfo,
} from '../contracts';
import { fetchVerifiedBinaryAsset, importEsmWithFallback } from '../assetLoader';
import {
  classifySqlStatement,
  DUCKDB_ESM_FALLBACK_URLS,
  DUCKDB_ESM_URL,
  DUCKDB_LICENSE_SPDX,
  DUCKDB_VERSION,
  DUCKDB_WASM_BYTES,
  DUCKDB_WASM_FALLBACK_URLS,
  DUCKDB_WASM_SHA256,
  DUCKDB_WASM_URL,
  DUCKDB_WORKER_BYTES,
  DUCKDB_WORKER_FALLBACK_URLS,
  DUCKDB_WORKER_SHA256,
  DUCKDB_WORKER_URL,
  escapeSqlLiteral,
  isDestructiveSql,
  MAX_QUERY_ROWS,
  parseCsvText,
  quoteSqlIdentifier,
  validateReadOnlySql,
} from '../manifest';
import {
  defaultDatabasePersistenceStore,
  estimateStorageQuota,
  isIndexedDbAvailable,
} from '../storage';

export const DUCKDB_CAPABILITIES: DatabaseCapabilities = {
  engineId: 'duckdb-wasm',
  name: 'DuckDB-WASM',
  version: DUCKDB_VERSION,
  dialect: 'duckdb',
  license: DUCKDB_LICENSE_SPDX,
  persistentStorageModes: ['memory-with-idb-snapshots', 'memory-volatile'],
  supportsTransactions: true,
  supportsParameterizedQueries: true,
  supportsSchemaInspection: true,
  supportsInlineRecordEdit: false,
  supportsCancellation: true,
  supportsBinaryImportExport: false,
  supportsCsvImportExport: true,
  supportsJsonImportExport: true,
  supportsSqlDump: true,
  supportsParquet: true,
  supportsArrow: true,
  supportedExtensions: ['parquet (built-in)', 'json (built-in)', 'csv auto (built-in)'],
  limitations: [
    'Runs analytical in-memory DuckDB-WASM in a dedicated Web Worker (~34 MB WASM binary, SHA-256 verified).',
    'Persistence uses IndexedDB SQL/table snapshots (restored on reload) rather than direct native .duckdb POSIX files.',
    'Unrestricted remote HTTP/S3 Parquet fetching is blocked unless explicitly allowed; register local files via registerFile().',
  ],
};

interface DuckDbConnection {
  query(sql: string): Promise<{
    numRows: number;
    schema: { fields: Array<{ name: string }> };
    toArray(): Array<Record<string, unknown> & { toJSON?: () => Record<string, unknown> }>;
  }>;
  prepare(sql: string): Promise<{
    query(...params: unknown[]): Promise<{
      numRows: number;
      schema: { fields: Array<{ name: string }> };
      toArray(): Array<Record<string, unknown> & { toJSON?: () => Record<string, unknown> }>;
    }>;
    close(): Promise<void>;
  }>;
  cancelSent(): Promise<boolean>;
  close(): Promise<void>;
}

interface DuckDbInstance {
  instantiate(wasmUrl: string): Promise<void>;
  connect(): Promise<DuckDbConnection>;
  registerFileBuffer(name: string, buffer: Uint8Array): Promise<void>;
  registerFileText(name: string, text: string): Promise<void>;
  dropFile?(name: string): Promise<void>;
  copyFileToBuffer(name: string): Promise<Uint8Array>;
  terminate(): Promise<void>;
}

interface DuckDbModule {
  AsyncDuckDB: new (logger: unknown, worker: Worker) => DuckDbInstance;
  VoidLogger: new () => unknown;
}

function normalizeDuckValue(v: unknown): unknown {
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Uint32Array && v.length === 4) {
    // Arrow 128-bit little-endian integer (e.g. DuckDB SUM(BIGINT) / HUGEINT)
    const big =
      BigInt(v[0]) |
      (BigInt(v[1]) << 32n) |
      (BigInt(v[2]) << 64n) |
      (BigInt.asIntN(32, BigInt(v[3])) << 96n);
    const asNum = Number(big);
    return Number.isSafeInteger(asNum) ? asNum : big.toString();
  }
  if (v instanceof Uint8Array) return Array.from(v);
  return v;
}

export class DuckDbWasmAdapter implements DatabaseAdapter {
  public readonly id = 'duckdb-wasm' as const;
  public readonly capabilities = DUCKDB_CAPABILITIES;
  private db: DuckDbInstance | null = null;
  private conn: DuckDbConnection | null = null;
  private worker: Worker | null = null;
  private workerBlobUrl: string | null = null;
  private wasmBlobUrl: string | null = null;
  private databaseId = '';
  private databaseName = 'analytics.duckdb';
  private execQueue: Promise<void> = Promise.resolve();
  private persistence: DatabasePersistenceStatus = {
    mode: 'memory-volatile',
    persistent: false,
    label: 'Closed',
  };

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.execQueue;
    let release!: () => void;
    this.execQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn, fn).finally(() => release());
  }

  public async open(options: DatabaseOpenOptions): Promise<DatabasePersistenceStatus> {
    this.databaseId = options.databaseId;
    this.databaseName = options.databaseName;
    options.onProgress?.(`Loading & verifying DuckDB-WASM ${DUCKDB_VERSION}...`);

    const [esmResult, wasmAsset, workerAsset] = await Promise.all([
      importEsmWithFallback<DuckDbModule>({
        engineId: this.id,
        label: `DuckDB-WASM ${DUCKDB_VERSION}`,
        urls: [DUCKDB_ESM_URL, ...DUCKDB_ESM_FALLBACK_URLS],
        onProgress: options.onProgress,
      }),
      fetchVerifiedBinaryAsset({
        engineId: this.id,
        runtimeId: 'duckdb-wasm',
        version: DUCKDB_VERSION,
        label: 'duckdb-eh.wasm',
        urls: [DUCKDB_WASM_URL, ...DUCKDB_WASM_FALLBACK_URLS],
        expectedBytes: DUCKDB_WASM_BYTES,
        expectedSha256: DUCKDB_WASM_SHA256,
        contentType: 'application/wasm',
        onProgress: options.onProgress,
      }),
      fetchVerifiedBinaryAsset({
        engineId: this.id,
        runtimeId: 'duckdb-wasm',
        version: DUCKDB_VERSION,
        label: 'duckdb-browser-eh.worker.js',
        urls: [DUCKDB_WORKER_URL, ...DUCKDB_WORKER_FALLBACK_URLS],
        expectedBytes: DUCKDB_WORKER_BYTES,
        expectedSha256: DUCKDB_WORKER_SHA256,
        contentType: 'application/javascript',
        onProgress: options.onProgress,
      }),
    ]);

    const mod = esmResult.mod;
    const wasmBuf = wasmAsset.bytes;
    const workerBuf = workerAsset.bytes;

    if (wasmAsset.fromCache && workerAsset.fromCache) {
      options.onLog?.('info', `DuckDB-WASM ${DUCKDB_VERSION} loaded from verified offline runtime cache.`);
    } else {
      const wasmHost = (() => {
        try { return new URL(wasmAsset.sourceUrl).host; } catch { return wasmAsset.sourceUrl; }
      })();
      if (wasmAsset.sourceUrl !== DUCKDB_WASM_URL || workerAsset.sourceUrl !== DUCKDB_WORKER_URL || esmResult.sourceUrl !== DUCKDB_ESM_URL) {
        options.onLog?.('warn', `DuckDB-WASM ${DUCKDB_VERSION} recovered via fallback CDN mirror (${wasmHost}).`);
      }
    }

    await this.close();
    this.workerBlobUrl = URL.createObjectURL(new Blob([workerBuf as BlobPart], { type: 'application/javascript' }));
    this.wasmBlobUrl = URL.createObjectURL(new Blob([wasmBuf as BlobPart], { type: 'application/wasm' }));
    this.worker = new Worker(this.workerBlobUrl);
    this.db = new mod.AsyncDuckDB(new mod.VoidLogger(), this.worker);
    options.onProgress?.('Instantiating DuckDB-WASM worker...');
    await this.db.instantiate(this.wasmBlobUrl);
    this.conn = await this.db.connect();

    const preferPersistent = options.preferPersistent !== false;
    const idbOk = preferPersistent && isIndexedDbAvailable();
    let corruptSnapshotWarning: string | null = null;
    if (idbOk) {
      try {
        const dumpBytes = await defaultDatabasePersistenceStore.loadBinaryBlob(this.databaseId);
        if (dumpBytes && dumpBytes.byteLength > 0) {
          const dumpSql = new TextDecoder().decode(dumpBytes);
          const restoreRes = await this.execute(dumpSql, { allowDestructive: true });
          if (!restoreRes.ok) {
            corruptSnapshotWarning = `Stored DuckDB snapshot could not be restored (${restoreRes.error || 'invalid SQL'}). Opened volatile to avoid overwriting saved snapshot.`;
            options.onLog?.('error', corruptSnapshotWarning);
          }
        }
      } catch (err) {
        corruptSnapshotWarning = `Stored DuckDB snapshot read failed (${err instanceof Error ? err.message : String(err)}). Opened volatile to preserve stored data.`;
        options.onLog?.('error', corruptSnapshotWarning);
      }
    }
    if (options.initialSql && !corruptSnapshotWarning) {
      await this.execute(options.initialSql, { allowDestructive: false });
    }

    const quota = await estimateStorageQuota();
    this.persistence = idbOk && !corruptSnapshotWarning
      ? {
          mode: 'memory-with-idb-snapshots',
          persistent: true,
          label: 'In-memory DuckDB with IndexedDB SQL snapshots',
          ...quota,
        }
      : {
          mode: 'memory-volatile',
          persistent: false,
          label: corruptSnapshotWarning ? 'In-memory DuckDB (snapshot preserved)' : 'In-memory DuckDB (volatile)',
          warning: corruptSnapshotWarning || 'IndexedDB unavailable; analytical tables are volatile.',
          ...quota,
        };
    options.onLog?.('success', `DuckDB-WASM ${DUCKDB_VERSION} ready (${this.persistence.label}).`);
    return this.getPersistenceStatus();
  }

  public isOpen(): boolean {
    return this.db !== null && this.conn !== null;
  }

  public getPersistenceStatus(): DatabasePersistenceStatus {
    return { ...this.persistence };
  }

  public async persist(): Promise<DatabasePersistenceStatus> {
    if (!this.isOpen() || !this.persistence.persistent) return this.getPersistenceStatus();
    const dump = await this.exportSqlDump();
    await defaultDatabasePersistenceStore.saveBinaryBlob(this.databaseId, new TextEncoder().encode(dump));
    const quota = await estimateStorageQuota();
    this.persistence = { ...this.persistence, ...quota };
    return this.getPersistenceStatus();
  }

  public async registerFile(name: string, bytes: Uint8Array): Promise<void> {
    if (!this.db) throw new DatabaseError('DuckDB is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    const raw = String(name ?? '');
    let hasControl = false;
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        hasControl = true;
        break;
      }
    }
    if (
      !raw ||
      hasControl ||
      raw.includes('\\') ||
      raw.includes("'") ||
      raw.includes('"') ||
      raw.includes(';') ||
      raw.includes('`')
    ) {
      throw new DatabaseError('Unsafe virtual file name rejected.', 'DB_POLICY_BLOCKED', { engineId: this.id });
    }
    const safeName = raw.replace(/^\/+/, '');
    if (
      !safeName ||
      safeName.includes('..') ||
      safeName.includes('//') ||
      !/^[A-Za-z0-9_-][A-Za-z0-9._/-]{0,127}$/.test(safeName)
    ) {
      throw new DatabaseError('Unsafe virtual file name rejected.', 'DB_POLICY_BLOCKED', { engineId: this.id });
    }
    await this.db.registerFileBuffer(safeName, new Uint8Array(bytes));
  }

  public async dropFile(name: string): Promise<void> {
    if (!this.db || !name) return;
    if (typeof this.db.dropFile === 'function') {
      try {
        await this.db.dropFile(name);
      } catch {
        // Ignore cleanup errors for already-removed or unsupported virtual files
      }
    }
  }

  public async exportParquetBytes(tableName: string): Promise<Uint8Array> {
    if (!this.db || !this.conn) throw new DatabaseError('DuckDB is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    const outName = `__export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.parquet`;
    const qTable = quoteSqlIdentifier(tableName, 'duckdb');
    try {
      await this.conn.query(`COPY ${qTable} TO '${outName}' (FORMAT PARQUET);`);
      return await this.db.copyFileToBuffer(outName);
    } finally {
      await this.dropFile(outName);
    }
  }

  public async execute(sql: string, options: DatabaseQueryOptions = {}): Promise<DatabaseQueryResult> {
    return this.runSerialized(async () => {
      const t0 = performance.now();
      if (!this.conn) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          truncated: false,
          error: 'DuckDB database is not open.',
          errorCode: 'DB_NOT_OPEN',
        };
      }
      if (!options.allowDestructive && isDestructiveSql(sql)) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          truncated: false,
          error: 'Destructive SQL blocked (DROP/TRUNCATE/unbounded DELETE/ALTER DROP). Confirm explicitly to proceed.',
          errorCode: 'DB_DESTRUCTIVE_BLOCKED',
        };
      }
      const statementType = classifySqlStatement(sql);
      if (options.readOnly) {
        const check = validateReadOnlySql(sql, 'duckdb');
        if (!check.allowed) {
          return {
            ok: false,
            columns: [],
            rows: [],
            rowCount: 0,
            durationMs: 0,
            truncated: false,
            error: check.reason || `Read-only mode blocks ${statementType} statements.`,
            errorCode: 'DB_POLICY_BLOCKED',
          };
        }
      }
      const maxRows = Math.min(options.maxRows ?? MAX_QUERY_ROWS, MAX_QUERY_ROWS);
      try {
        let table;
        if (options.params && options.params.length > 0) {
          const stmt = await this.conn.prepare(sql);
          try {
            table = await stmt.query(...options.params);
          } finally {
            await stmt.close().catch(() => {});
          }
        } else {
          table = await this.conn.query(sql);
        }
        const columns = table.schema.fields.map((f) => f.name);
        const rawArr = table.toArray();
        const totalRows = rawArr.length;
        const offset = Math.max(0, options.offset ?? 0);
        const sliced = rawArr.slice(offset, offset + maxRows).map((r) => {
          const plain = typeof r.toJSON === 'function' ? r.toJSON() : r;
          const out: Record<string, unknown> = {};
          for (const c of columns) {
            out[c] = normalizeDuckValue(plain[c]);
          }
          return out;
        });
        return {
          ok: true,
          columns,
          rows: sliced,
          rowCount: sliced.length,
          totalRows,
          durationMs: Math.round(performance.now() - t0),
          truncated: totalRows > offset + maxRows,
          statementType,
        };
      } catch (err) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: Math.round(performance.now() - t0),
          truncated: false,
          statementType,
          error: err instanceof Error ? err.message : String(err),
          errorCode: 'DB_QUERY_FAILED',
        };
      }
    });
  }

  public async transaction<T>(
    fn: (exec: (sql: string, params?: unknown[]) => Promise<DatabaseQueryResult>) => Promise<T>,
  ): Promise<T> {
    if (!this.conn) throw new DatabaseError('DuckDB is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    await this.conn.query('BEGIN TRANSACTION;');
    try {
      const result = await fn((sql, params) => this.execute(sql, { params, allowDestructive: true }));
      await this.conn.query('COMMIT;');
      if (this.persistence.persistent) {
        try { await this.persist(); } catch {}
      }
      return result;
    } catch (err) {
      try { await this.conn.query('ROLLBACK;'); } catch {}
      throw err;
    }
  }

  public cancel(): void {
    if (this.conn) {
      void this.conn.cancelSent().catch(() => {});
    }
  }

  public async inspectSchema(): Promise<DatabaseSchemaInfo> {
    const tRes = await this.execute(
      `SELECT table_schema, table_name, table_type
       FROM information_schema.tables
       WHERE table_schema = 'main'
       ORDER BY table_type, table_name;`,
      { readOnly: true },
    );
    const tables: DatabaseTableInfo[] = [];
    const views: DatabaseTableInfo[] = [];
    for (const row of tRes.rows) {
      const name = String(row.table_name || '');
      const isView = String(row.table_type || '').toUpperCase().includes('VIEW');
      const qName = quoteSqlIdentifier(name, 'duckdb');
      const dRes = await this.execute(`DESCRIBE ${qName};`, { readOnly: true });
      const columns: DatabaseColumnInfo[] = dRes.rows.map((c) => ({
        name: String(c.column_name || ''),
        type: String(c.column_type || ''),
        nullable: String(c.null || 'YES').toUpperCase() !== 'NO',
        primaryKey: String(c.key || '').toUpperCase() === 'PRI',
        defaultValue: c.default !== null && c.default !== undefined ? String(c.default) : null,
      }));
      let rowCount: number | undefined;
      try {
        const cnt = await this.execute(`SELECT COUNT(*) AS cnt FROM ${qName};`, { readOnly: true });
        rowCount = Number(cnt.rows[0]?.cnt ?? 0);
      } catch {}
      const constraints: DatabaseConstraintInfo[] = [];
      if (!isView) {
        try {
          const conRes = await this.execute(
            `SELECT constraint_type, constraint_text FROM duckdb_constraints() WHERE schema_name = 'main' AND table_name = ${escapeSqlLiteral(name)};`,
            { readOnly: true },
          );
          for (const cr of conRes.rows) {
            const cType = String(cr.constraint_type || '').toUpperCase();
            const cText = String(cr.constraint_text || '');
            if (cType === 'FOREIGN KEY') {
              const m = /FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([^(]+)\(([^)]+)\)/i.exec(cText);
              if (m) {
                constraints.push({
                  name: `fk_${name}_${m[1].trim()}`,
                  tableName: name,
                  type: 'FOREIGN KEY',
                  detail: `${m[1].trim().replace(/"/g, '')} -> ${m[2].trim().replace(/"/g, '')}(${m[3].trim().replace(/"/g, '')})`,
                });
              }
            } else if (cType === 'PRIMARY KEY') {
              constraints.push({
                name: `pk_${name}`,
                tableName: name,
                type: 'PRIMARY KEY',
                detail: cText,
              });
            }
          }
        } catch {
          // Leave constraints empty when build does not expose duckdb_constraints()
        }
      }
      const info: DatabaseTableInfo = {
        schema: 'main',
        name,
        type: isView ? 'view' : 'table',
        rowCount,
        columns,
        indexes: [],
        constraints,
      };
      if (isView) views.push(info);
      else tables.push(info);
    }
    return {
      engineId: this.id,
      databaseName: this.databaseName,
      tables,
      views,
      extensions: this.capabilities.supportedExtensions,
      inspectedAt: Date.now(),
    };
  }

  public async exportSqlDump(): Promise<string> {
    const schema = await this.inspectSchema();
    const lines: string[] = ['-- GB Coder DuckDB-WASM SQL Snapshot'];
    for (const t of schema.tables) {
      const qTable = quoteSqlIdentifier(t.name, 'duckdb');
      const colDefs = t.columns.map((c) => `${quoteSqlIdentifier(c.name, 'duckdb')} ${c.type || 'VARCHAR'}`).join(', ');
      lines.push(`CREATE OR REPLACE TABLE ${qTable} (${colDefs});`);
      const data = await this.execute(`SELECT * FROM ${qTable};`, { readOnly: true, maxRows: MAX_QUERY_ROWS });
      for (const r of data.rows) {
        const cols = data.columns.map((c) => quoteSqlIdentifier(c, 'duckdb')).join(', ');
        const vals = data.columns.map((c) => escapeSqlLiteral(r[c])).join(', ');
        lines.push(`INSERT INTO ${qTable} (${cols}) VALUES (${vals});`);
      }
    }
    return `${lines.join('\n')}\n`;
  }

  public async importCsv(tableName: string, csvText: string, options?: { replace?: boolean }): Promise<DatabaseQueryResult> {
    if (!this.db) throw new DatabaseError('DuckDB is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    const rand = Math.random().toString(36).slice(2, 10);
    const virtualName = `__gbc_csv_${Date.now().toString(36)}_${rand}.csv`;
    const qTable = quoteSqlIdentifier(tableName, 'duckdb');
    await this.db.registerFileText(virtualName, csvText);
    try {
      if (options?.replace) {
        // Stage into a temporary table first so corrupt CSV input never destroys an existing table.
        const stageName = `__gbc_csv_stage_${Date.now().toString(36)}_${rand}`;
        const qStage = quoteSqlIdentifier(stageName, 'duckdb');
        const stageRes = await this.execute(
          `CREATE TABLE ${qStage} AS SELECT * FROM read_csv_auto('${virtualName}');`,
          { allowDestructive: false },
        );
        if (!stageRes.ok) return stageRes;
        try {
          await this.transaction(async (exec) => {
            const dropRes = await exec(`DROP TABLE IF EXISTS ${qTable};`);
            if (!dropRes.ok) throw new DatabaseError(dropRes.error || 'Failed to replace table.', 'DB_QUERY_FAILED');
            const renameRes = await exec(`ALTER TABLE ${qStage} RENAME TO ${qTable};`);
            if (!renameRes.ok) throw new DatabaseError(renameRes.error || 'Failed to promote staged CSV table.', 'DB_QUERY_FAILED');
          });
        } catch (swapErr) {
          await this.execute(`DROP TABLE IF EXISTS ${qStage};`, { allowDestructive: true }).catch(() => {});
          return {
            ok: false,
            columns: [],
            rows: [],
            rowCount: 0,
            durationMs: stageRes.durationMs,
            truncated: false,
            error: swapErr instanceof Error ? swapErr.message : String(swapErr),
            errorCode: 'DB_QUERY_FAILED',
            statementType: 'IMPORT_CSV',
          };
        }
      } else {
        const createRes = await this.execute(
          `CREATE TABLE IF NOT EXISTS ${qTable} AS SELECT * FROM read_csv_auto('${virtualName}');`,
          { allowDestructive: false },
        );
        if (!createRes.ok) return createRes;
      }
      return await this.execute(`SELECT * FROM ${qTable} LIMIT 50;`, { readOnly: true });
    } finally {
      await this.dropFile(virtualName);
    }
  }

  public async importJson(
    tableName: string,
    rows: Array<Record<string, unknown>>,
    options?: { replace?: boolean },
  ): Promise<DatabaseQueryResult> {
    if (!Array.isArray(rows) || rows.length === 0) {
      return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'JSON array is empty.' };
    }
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r || {})))];
    const escapeCsvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const csvLines = [
      cols.map(escapeCsvField).join(','),
      ...rows.map((r) =>
        cols
          .map((c) => {
            const v = r[c];
            if (v === null || v === undefined) return '';
            const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
            return escapeCsvField(s);
          })
          .join(','),
      ),
    ];
    return this.importCsv(tableName, csvLines.join('\n'), options);
  }

  public async importCsvFallback(tableName: string, csvText: string): Promise<DatabaseQueryResult> {
    const parsed = parseCsvText(csvText);
    return this.importJson(tableName, parsed.rows, { replace: true });
  }

  private async closeInternal(shouldPersist: boolean): Promise<void> {
    if (shouldPersist && this.isOpen() && this.persistence.persistent) {
      try {
        await this.persist();
      } catch {
        // Non-fatal shutdown save error
      }
    }
    if (this.conn) {
      try { await this.conn.close(); } catch {}
      this.conn = null;
    }
    if (this.db) {
      try { await this.db.terminate(); } catch {}
      this.db = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerBlobUrl) {
      URL.revokeObjectURL(this.workerBlobUrl);
      this.workerBlobUrl = null;
    }
    if (this.wasmBlobUrl) {
      URL.revokeObjectURL(this.wasmBlobUrl);
      this.wasmBlobUrl = null;
    }
  }

  public async close(): Promise<void> {
    await this.closeInternal(true);
  }

  public dispose(): void {
    // Never flush uncommitted state to IndexedDB during forced disposal (e.g. failed lab rollback).
    void this.closeInternal(false);
  }
}

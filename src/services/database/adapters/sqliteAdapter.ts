import {
  DatabaseError,
  type DatabaseAdapter,
  type DatabaseCapabilities,
  type DatabaseColumnInfo,
  type DatabaseConstraintInfo,
  type DatabaseIndexInfo,
  type DatabaseOpenOptions,
  type DatabasePersistenceStatus,
  type DatabaseQueryOptions,
  type DatabaseQueryResult,
  type DatabaseSchemaInfo,
  type DatabaseTableInfo,
} from '../contracts';
import { fetchVerifiedBinaryAsset } from '../assetLoader';
import {
  classifySqlStatement,
  escapeSqlLiteral,
  isDestructiveSql,
  MAX_QUERY_ROWS,
  parseCsvText,
  quoteSqlIdentifier,
  SQLITE_ESM_URL,
  SQLITE_LICENSE_SPDX,
  SQLITE_WASM_BYTES,
  SQLITE_WASM_SHA256,
  SQLITE_WASM_URL,
  SQLITE_WASM_VERSION,
  validateReadOnlySql,
} from '../manifest';
import {
  defaultDatabasePersistenceStore,
  estimateStorageQuota,
  isIndexedDbAvailable,
} from '../storage';

export const SQLITE_CAPABILITIES: DatabaseCapabilities = {
  engineId: 'sqlite-wasm',
  name: 'SQLite WASM',
  version: SQLITE_WASM_VERSION,
  dialect: 'sqlite',
  license: SQLITE_LICENSE_SPDX,
  persistentStorageModes: ['indexeddb', 'memory-volatile'],
  supportsTransactions: true,
  supportsParameterizedQueries: true,
  supportsSchemaInspection: true,
  supportsInlineRecordEdit: true,
  supportsCancellation: true,
  supportsBinaryImportExport: true,
  supportsCsvImportExport: true,
  supportsJsonImportExport: true,
  supportsSqlDump: true,
  supportsParquet: false,
  supportsArrow: false,
  supportedExtensions: ['FTS5', 'JSON1', 'RTree (build-included)'],
  limitations: [
    'Client-side embedded SQLite database; no TCP server or multi-process file locking.',
    'Persisted per project via IndexedDB binary snapshots (call persist() or auto-saved after mutations).',
    'No native C loadable extensions (.so/.dll) or arbitrary filesystem paths outside virtual DB.',
  ],
};

interface Sqlite3Module {
  oo1: {
    DB: new (filename?: string, flags?: string) => SqliteDb;
  };
  capi: {
    sqlite3_js_db_export(db: SqliteDb): Uint8Array;
    sqlite3_deserialize(
      pointer: number,
      schema: string,
      data: number,
      dbSize: number,
      bufferSize: number,
      flags: number,
    ): number;
    SQLITE_DESERIALIZE_FREEONCLOSE: number;
    SQLITE_DESERIALIZE_RESIZEABLE: number;
  };
  wasm: {
    allocFromTypedArray(bytes: Uint8Array): number;
  };
}

interface SqliteDb {
  pointer: number;
  exec(opts: {
    sql: string;
    bind?: unknown[];
    rowMode?: 'object' | 'array';
    returnValue?: 'resultRows' | 'this';
    columnNames?: string[];
  }): Array<Record<string, unknown>> | unknown[];
  changes(): number;
  close(): void;
}

export class SqliteWasmAdapter implements DatabaseAdapter {
  public readonly id = 'sqlite-wasm' as const;
  public readonly capabilities = SQLITE_CAPABILITIES;
  private sqlite3: Sqlite3Module | null = null;
  private db: SqliteDb | null = null;
  private databaseId = '';
  private databaseName = 'default.sqlite';
  private cancelled = false;
  private execQueue: Promise<void> = Promise.resolve();
  private persistence: DatabasePersistenceStatus = {
    mode: 'memory-volatile',
    persistent: false,
    label: 'Closed',
  };

  private async loadSqliteModule(onProgress?: (label: string) => void): Promise<Sqlite3Module> {
    if (this.sqlite3) return this.sqlite3;
    const wasmAsset = await fetchVerifiedBinaryAsset({
      engineId: this.id,
      runtimeId: 'sqlite-wasm',
      version: SQLITE_WASM_VERSION,
      label: 'sqlite3.wasm',
      urls: [SQLITE_WASM_URL],
      expectedBytes: SQLITE_WASM_BYTES,
      expectedSha256: SQLITE_WASM_SHA256,
      contentType: 'application/wasm',
      onProgress,
    });
    const wasmBuf = wasmAsset.bytes.buffer.slice(
      wasmAsset.bytes.byteOffset,
      wasmAsset.bytes.byteOffset + wasmAsset.bytes.byteLength,
    );
    const mod = (await import(/* @vite-ignore */ SQLITE_ESM_URL)) as {
      default: (opts: Record<string, unknown>) => Promise<Sqlite3Module>;
    };
    const sqlite3 = await mod.default({
      wasmBinary: wasmBuf,
      locateFile: (file: string) => {
        if (file.endsWith('.wasm')) return SQLITE_WASM_URL;
        return `https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@${SQLITE_WASM_VERSION}/dist/${file}`;
      },
      print: () => {},
      printErr: () => {},
    });
    this.sqlite3 = sqlite3;
    return sqlite3;
  }

  private openDbFromBytes(bytes?: Uint8Array | null): SqliteDb {
    if (!this.sqlite3) throw new DatabaseError('SQLite WASM module not loaded.', 'DB_NOT_OPEN', { engineId: this.id });
    const db = new this.sqlite3.oo1.DB(':memory:', 'ct');
    if (bytes && bytes.byteLength > 0) {
      const copy = new Uint8Array(bytes);
      const ptr = this.sqlite3.wasm.allocFromTypedArray(copy);
      const flags =
        this.sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE |
        this.sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE;
      const rc = this.sqlite3.capi.sqlite3_deserialize(
        db.pointer,
        'main',
        ptr,
        copy.byteLength,
        copy.byteLength,
        flags,
      );
      if (rc !== 0) {
        db.close();
        throw new DatabaseError(`sqlite3_deserialize failed (rc=${rc}). File may be corrupt.`, 'DB_CORRUPT_BACKUP', {
          engineId: this.id,
        });
      }
    }
    return db;
  }

  public async open(options: DatabaseOpenOptions): Promise<DatabasePersistenceStatus> {
    options.onProgress?.(`Loading SQLite WASM ${SQLITE_WASM_VERSION}...`);
    this.databaseId = options.databaseId;
    this.databaseName = options.databaseName;
    this.cancelled = false;
    await this.loadSqliteModule(options.onProgress);

    if (this.db) {
      try { this.db.close(); } catch {}
      this.db = null;
    }

    const preferPersistent = options.preferPersistent !== false;
    let initialBytes: Uint8Array | null = options.initialBytes ?? null;
    const idbOk = preferPersistent && isIndexedDbAvailable();

    if (!initialBytes && idbOk) {
      try {
        initialBytes = await defaultDatabasePersistenceStore.loadBinaryBlob(this.databaseId);
      } catch {
        // Recover cleanly to empty database if read fails
      }
    }

    this.db = this.openDbFromBytes(initialBytes);
    if (options.initialSql && !initialBytes) {
      await this.execute(options.initialSql, { allowDestructive: false });
    }

    const quota = await estimateStorageQuota();
    this.persistence = idbOk
      ? {
          mode: 'indexeddb',
          persistent: true,
          label: 'IndexedDB binary persistence (project-scoped)',
          ...quota,
        }
      : {
          mode: 'memory-volatile',
          persistent: false,
          label: 'In-memory (volatile)',
          warning: 'IndexedDB unavailable; changes will be lost on reload unless exported.',
          ...quota,
        };

    if (idbOk) {
      await this.persist();
    }
    options.onLog?.('success', `SQLite WASM ${SQLITE_WASM_VERSION} ready (${this.persistence.label}).`);
    return this.getPersistenceStatus();
  }

  public isOpen(): boolean {
    return this.db !== null;
  }

  public getPersistenceStatus(): DatabasePersistenceStatus {
    return { ...this.persistence };
  }

  public async persist(): Promise<DatabasePersistenceStatus> {
    if (!this.db || !this.sqlite3 || !this.persistence.persistent) {
      return this.getPersistenceStatus();
    }
    const bytes = this.sqlite3.capi.sqlite3_js_db_export(this.db);
    await defaultDatabasePersistenceStore.saveBinaryBlob(this.databaseId, bytes);
    const quota = await estimateStorageQuota();
    this.persistence = { ...this.persistence, ...quota };
    return this.getPersistenceStatus();
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.execQueue;
    let release!: () => void;
    this.execQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn, fn).finally(() => release());
  }

  private async executeUnlocked(sql: string, options: DatabaseQueryOptions = {}): Promise<DatabaseQueryResult> {
    const t0 = performance.now();
    if (!this.db) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: 0,
        truncated: false,
        error: 'SQLite database is not open.',
        errorCode: 'DB_NOT_OPEN',
      };
    }
    if (this.cancelled) {
      this.cancelled = false;
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: 0,
        truncated: false,
        error: 'Query cancelled.',
        errorCode: 'DB_QUERY_CANCELLED',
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
      const check = validateReadOnlySql(sql, 'sqlite');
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
    let enabledNativeReadOnly = false;
    try {
      if (options.readOnly) {
        // Real SQLite engine-level read-only enforcement (#63) in addition to syntactic guard.
        this.db.exec({ sql: 'PRAGMA query_only = ON;' });
        enabledNativeReadOnly = true;
      }
      const columnNames: string[] = [];
      const execOpts: {
        sql: string;
        bind?: unknown[];
        rowMode: 'object';
        returnValue: 'resultRows';
        columnNames: string[];
      } = {
        sql,
        rowMode: 'object',
        returnValue: 'resultRows',
        columnNames,
      };
      if (options.params && options.params.length > 0) {
        execOpts.bind = options.params;
      }
      const rawRows = (this.db.exec(execOpts) || []) as Array<Record<string, unknown>>;
      const totalRows = rawRows.length;
      const offset = Math.max(0, options.offset ?? 0);
      const sliced = rawRows.slice(offset, offset + maxRows);
      const columns =
        columnNames.length > 0
          ? columnNames
          : sliced.length > 0
            ? Object.keys(sliced[0])
            : [];
      const rowsAffected = this.db.changes();
      const durationMs = Math.round(performance.now() - t0);

      if (
        !options.readOnly &&
        !options.skipPersist &&
        this.persistence.persistent &&
        /^(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE|VACUUM|PRAGMA)$/.test(statementType)
      ) {
        try {
          await this.persist();
        } catch (persistErr) {
          const pMsg = persistErr instanceof Error ? persistErr.message : String(persistErr);
          const isQuota = /quota|storage.*full|QuotaExceededError/i.test(pMsg);
          return {
            ok: false,
            columns: [],
            rows: [],
            rowCount: 0,
            durationMs,
            truncated: false,
            statementType,
            error: `SQLite query executed in memory, but persisting to IndexedDB failed: ${pMsg}`,
            errorCode: isQuota ? 'DB_QUOTA_EXCEEDED' : 'DB_QUERY_FAILED',
          };
        }
      }

      return {
        ok: true,
        columns,
        rows: sliced,
        rowCount: sliced.length,
        totalRows,
        rowsAffected,
        durationMs,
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
    } finally {
      if (enabledNativeReadOnly && this.db) {
        try {
          this.db.exec({ sql: 'PRAGMA query_only = OFF;' });
        } catch {
          // Ignore teardown error if connection closed
        }
      }
    }
  }

  public async execute(sql: string, options: DatabaseQueryOptions = {}): Promise<DatabaseQueryResult> {
    return this.runSerialized(() => this.executeUnlocked(sql, options));
  }

  public async transaction<T>(
    fn: (exec: (sql: string, params?: unknown[]) => Promise<DatabaseQueryResult>) => Promise<T>,
  ): Promise<T> {
    return this.runSerialized(async () => {
      if (!this.db) throw new DatabaseError('SQLite database is not open.', 'DB_NOT_OPEN', { engineId: this.id });
      this.db.exec({ sql: 'BEGIN TRANSACTION;' });
      try {
        const result = await fn((sql, params) =>
          this.executeUnlocked(sql, { params, allowDestructive: true, skipPersist: true }),
        );
        this.db.exec({ sql: 'COMMIT;' });
        if (this.persistence.persistent) await this.persist();
        return result;
      } catch (err) {
        try { this.db.exec({ sql: 'ROLLBACK;' }); } catch {}
        throw err;
      }
    });
  }

  public cancel(): void {
    this.cancelled = true;
  }

  public async inspectSchema(): Promise<DatabaseSchemaInfo> {
    if (!this.db) throw new DatabaseError('SQLite database is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    const masterRes = await this.execute(
      `SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name;`,
      { readOnly: true },
    );
    const tables: DatabaseTableInfo[] = [];
    const views: DatabaseTableInfo[] = [];

    for (const row of masterRes.rows) {
      const name = String(row.name || '');
      const type = row.type === 'view' ? 'view' : 'table';
      const sql = row.sql ? String(row.sql) : undefined;
      const quoted = quoteSqlIdentifier(name, 'sqlite');

      const colRes = await this.execute(`PRAGMA table_info(${quoted});`, { readOnly: true });
      const columns: DatabaseColumnInfo[] = colRes.rows.map((c) => ({
        name: String(c.name || ''),
        type: String(c.type || 'ANY'),
        nullable: Number(c.notnull) === 0,
        primaryKey: Number(c.pk) > 0,
        defaultValue: c.dflt_value !== null && c.dflt_value !== undefined ? String(c.dflt_value) : null,
      }));

      const indexes: DatabaseIndexInfo[] = [];
      const constraints: DatabaseConstraintInfo[] = [];
      for (const col of columns) {
        if (col.primaryKey) {
          constraints.push({ name: `pk_${name}_${col.name}`, tableName: name, type: 'PRIMARY KEY', detail: col.name });
        }
        if (!col.nullable) {
          constraints.push({ name: `nn_${name}_${col.name}`, tableName: name, type: 'NOT NULL', detail: col.name });
        }
      }

      if (type === 'table') {
        const idxList = await this.execute(`PRAGMA index_list(${quoted});`, { readOnly: true });
        for (const ix of idxList.rows) {
          const ixName = String(ix.name || '');
          const ixCols = await this.execute(`PRAGMA index_info(${quoteSqlIdentifier(ixName, 'sqlite')});`, { readOnly: true });
          indexes.push({
            name: ixName,
            tableName: name,
            unique: Number(ix.unique) === 1,
            columns: ixCols.rows.map((r) => String(r.name || '')),
          });
        }
        const fkList = await this.execute(`PRAGMA foreign_key_list(${quoted});`, { readOnly: true });
        for (const fk of fkList.rows) {
          constraints.push({
            name: `fk_${name}_${String(fk.from)}`,
            tableName: name,
            type: 'FOREIGN KEY',
            detail: `${String(fk.from)} -> ${String(fk.table)}(${String(fk.to)})`,
          });
        }
      }

      let rowCount: number | undefined;
      try {
        const cnt = await this.execute(`SELECT COUNT(*) AS cnt FROM ${quoted};`, { readOnly: true });
        rowCount = Number(cnt.rows[0]?.cnt ?? 0);
      } catch {}

      const info: DatabaseTableInfo = { schema: 'main', name, type, rowCount, columns, indexes, constraints, sql };
      if (type === 'view') views.push(info);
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
    const lines: string[] = ['-- GB Coder SQLite WASM Dump', 'BEGIN TRANSACTION;'];
    for (const t of schema.tables) {
      if (t.sql) lines.push(`${t.sql.replace(/;?\s*$/, ';')}`);
      const qTable = quoteSqlIdentifier(t.name, 'sqlite');
      const data = await this.execute(`SELECT * FROM ${qTable};`, { readOnly: true, maxRows: MAX_QUERY_ROWS });
      for (const r of data.rows) {
        const cols = data.columns.map((c) => quoteSqlIdentifier(c, 'sqlite')).join(', ');
        const vals = data.columns.map((c) => escapeSqlLiteral(r[c])).join(', ');
        lines.push(`INSERT INTO ${qTable} (${cols}) VALUES (${vals});`);
      }
    }
    for (const v of schema.views) {
      if (v.sql) lines.push(`${v.sql.replace(/;?\s*$/, ';')}`);
    }
    lines.push('COMMIT;');
    return `${lines.join('\n')}\n`;
  }

  public async exportBinary(): Promise<Uint8Array> {
    if (!this.db || !this.sqlite3) {
      throw new DatabaseError('SQLite database is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    }
    return new Uint8Array(this.sqlite3.capi.sqlite3_js_db_export(this.db));
  }

  public async importBinary(bytes: Uint8Array): Promise<void> {
    if (!this.sqlite3) await this.loadSqliteModule();
    const nextDb = this.openDbFromBytes(bytes);
    // Validate & persist BEFORE swapping so quota failures never destroy the live DB.
    if (this.persistence.persistent && this.sqlite3) {
      try {
        const exported = this.sqlite3.capi.sqlite3_js_db_export(nextDb);
        await defaultDatabasePersistenceStore.saveBinaryBlob(this.databaseId, exported);
      } catch (err) {
        try { nextDb.close(); } catch {}
        throw err;
      }
    }
    if (this.db) {
      try { this.db.close(); } catch {}
    }
    this.db = nextDb;
    if (this.persistence.persistent) {
      const quota = await estimateStorageQuota();
      this.persistence = { ...this.persistence, ...quota };
    }
  }

  public async importCsv(tableName: string, csvText: string, options?: { replace?: boolean }): Promise<DatabaseQueryResult> {
    const parsed = parseCsvText(csvText);
    if (parsed.columns.length === 0) {
      return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'CSV is empty.' };
    }
    const qTable = quoteSqlIdentifier(tableName, 'sqlite');
    const colDefs = parsed.columns.map((c) => `${quoteSqlIdentifier(c, 'sqlite')} TEXT`).join(', ');
    await this.transaction(async (exec) => {
      if (options?.replace) await exec(`DROP TABLE IF EXISTS ${qTable};`);
      await exec(`CREATE TABLE IF NOT EXISTS ${qTable} (${colDefs});`);
      const placeholders = parsed.columns.map(() => '?').join(', ');
      const colList = parsed.columns.map((c) => quoteSqlIdentifier(c, 'sqlite')).join(', ');
      for (const row of parsed.rows) {
        await exec(`INSERT INTO ${qTable} (${colList}) VALUES (${placeholders});`, parsed.columns.map((c) => row[c]));
      }
    });
    return {
      ok: true,
      columns: parsed.columns,
      rows: parsed.rows.slice(0, 50),
      rowCount: parsed.rows.length,
      rowsAffected: parsed.rows.length,
      durationMs: 0,
      truncated: parsed.rows.length > 50,
      statementType: 'IMPORT_CSV',
    };
  }

  public async importJson(
    tableName: string,
    rows: Array<Record<string, unknown>>,
    options?: { replace?: boolean },
  ): Promise<DatabaseQueryResult> {
    if (!Array.isArray(rows) || rows.length === 0) {
      return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'JSON array is empty.' };
    }
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r || {})))];
    const qTable = quoteSqlIdentifier(tableName, 'sqlite');
    const colDefs = columns.map((c) => `${quoteSqlIdentifier(c, 'sqlite')} TEXT`).join(', ');
    await this.transaction(async (exec) => {
      if (options?.replace) await exec(`DROP TABLE IF EXISTS ${qTable};`);
      await exec(`CREATE TABLE IF NOT EXISTS ${qTable} (${colDefs});`);
      const colList = columns.map((c) => quoteSqlIdentifier(c, 'sqlite')).join(', ');
      const placeholders = columns.map(() => '?').join(', ');
      for (const row of rows) {
        const vals = columns.map((c) => {
          const v = row[c];
          if (v === undefined || v === null) return null;
          return typeof v === 'object' ? JSON.stringify(v) : v;
        });
        await exec(`INSERT INTO ${qTable} (${colList}) VALUES (${placeholders});`, vals);
      }
    });
    return {
      ok: true,
      columns,
      rows: rows.slice(0, 50),
      rowCount: rows.length,
      rowsAffected: rows.length,
      durationMs: 0,
      truncated: rows.length > 50,
      statementType: 'IMPORT_JSON',
    };
  }

  public async close(): Promise<void> {
    if (this.db) {
      if (this.persistence.persistent) {
        await this.persist().catch(() => {});
      }
      try { this.db.close(); } catch {}
      this.db = null;
    }
  }

  public dispose(): void {
    if (this.db) {
      try { this.db.close(); } catch {}
      this.db = null;
    }
    this.cancelled = false;
  }
}

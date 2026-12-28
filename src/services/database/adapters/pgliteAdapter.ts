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
  PGLITE_DATA_BYTES,
  PGLITE_DATA_SHA256,
  PGLITE_DATA_URL,
  PGLITE_ESM_URL,
  PGLITE_LICENSE_SPDX,
  PGLITE_VERSION,
  PGLITE_WASM_BYTES,
  PGLITE_WASM_SHA256,
  PGLITE_WASM_URL,
  quoteSqlIdentifier,
  validateReadOnlySql,
} from '../manifest';
import { estimateStorageQuota, isIndexedDbAvailable } from '../storage';

export const PGLITE_CAPABILITIES: DatabaseCapabilities = {
  engineId: 'pglite',
  name: 'PGlite (PostgreSQL WASM)',
  version: PGLITE_VERSION,
  dialect: 'postgresql',
  license: PGLITE_LICENSE_SPDX,
  persistentStorageModes: ['indexeddb', 'memory-volatile'],
  supportsTransactions: true,
  supportsParameterizedQueries: true,
  supportsSchemaInspection: true,
  supportsInlineRecordEdit: true,
  supportsCancellation: true,
  supportsBinaryImportExport: false,
  supportsCsvImportExport: true,
  supportsJsonImportExport: true,
  supportsSqlDump: true,
  supportsParquet: false,
  supportsArrow: false,
  supportedExtensions: ['pg_trgm', 'citext', 'hstore', 'uuid-ossp', 'fuzzystrmatch (when loaded)'],
  limitations: [
    'Single-connection browser-local PostgreSQL WASM (no TCP port 5432, no native server daemon, no multi-client pooling).',
    'Uses native PGlite IdbFs (idb://...) for persistent project-scoped storage; falls back to MemoryFS when IndexedDB is unavailable.',
    'Unsupported: PostGIS native binaries, logical replication, dblink, and unrestricted outbound network extensions.',
  ],
};

interface PGliteResult {
  rows: Array<Record<string, unknown>>;
  fields?: Array<{ name: string; dataTypeID?: number }>;
  affectedRows?: number;
}

interface PGliteInstance {
  query(sql: string, params?: unknown[]): Promise<PGliteResult>;
  exec(sql: string): Promise<PGliteResult[]>;
  transaction<T>(fn: (tx: { query(sql: string, params?: unknown[]): Promise<PGliteResult> }) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  waitReady: Promise<void>;
}

interface PGliteModule {
  PGlite: new (opts?: Record<string, unknown>) => PGliteInstance;
}

export class PGliteAdapter implements DatabaseAdapter {
  public readonly id = 'pglite' as const;
  public readonly capabilities = PGLITE_CAPABILITIES;
  private pgMod: PGliteModule | null = null;
  private cachedWasmModule: WebAssembly.Module | null = null;
  private cachedFsBundle: Blob | null = null;
  private db: PGliteInstance | null = null;
  private databaseName = 'postgres';
  private cancelled = false;
  private execQueue: Promise<void> = Promise.resolve();
  private persistence: DatabasePersistenceStatus = {
    mode: 'memory-volatile',
    persistent: false,
    label: 'Closed',
  };

  private async loadAssets(onProgress?: (label: string) => void): Promise<void> {
    if (this.pgMod && this.cachedWasmModule && this.cachedFsBundle) return;
    onProgress?.(`Downloading & verifying PGlite ${PGLITE_VERSION}...`);
    const [mod, wasmAsset, dataAsset] = await Promise.all([
      import(/* @vite-ignore */ PGLITE_ESM_URL) as Promise<PGliteModule>,
      fetchVerifiedBinaryAsset({
        engineId: this.id,
        runtimeId: 'pglite',
        version: PGLITE_VERSION,
        label: 'pglite.wasm',
        urls: [PGLITE_WASM_URL],
        expectedBytes: PGLITE_WASM_BYTES,
        expectedSha256: PGLITE_WASM_SHA256,
        contentType: 'application/wasm',
        onProgress,
      }),
      fetchVerifiedBinaryAsset({
        engineId: this.id,
        runtimeId: 'pglite',
        version: PGLITE_VERSION,
        label: 'pglite.data',
        urls: [PGLITE_DATA_URL],
        expectedBytes: PGLITE_DATA_BYTES,
        expectedSha256: PGLITE_DATA_SHA256,
        contentType: 'application/octet-stream',
        onProgress,
      }),
    ]);
    const wasmBuf = wasmAsset.bytes.buffer.slice(
      wasmAsset.bytes.byteOffset,
      wasmAsset.bytes.byteOffset + wasmAsset.bytes.byteLength,
    ) as ArrayBuffer;
    const dataBuf = dataAsset.bytes.buffer.slice(
      dataAsset.bytes.byteOffset,
      dataAsset.bytes.byteOffset + dataAsset.bytes.byteLength,
    ) as ArrayBuffer;
    this.cachedWasmModule = await WebAssembly.compile(wasmBuf);
    this.cachedFsBundle = new Blob([dataBuf], { type: 'application/octet-stream' });
    this.pgMod = mod;
  }

  public async open(options: DatabaseOpenOptions): Promise<DatabasePersistenceStatus> {
    this.databaseName = options.databaseName;
    this.cancelled = false;
    await this.loadAssets(options.onProgress);

    if (this.db) {
      try { await this.db.close(); } catch {}
      this.db = null;
    }

    const preferPersistent = options.preferPersistent !== false;
    const idbOk = preferPersistent && isIndexedDbAvailable();
    const safeProject = options.projectId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeDb = options.databaseId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dataDir = idbOk ? `idb://gb-pglite-${safeProject}-${safeDb}` : undefined;

    options.onProgress?.('Booting PostgreSQL WASM instance...');
    const instance = new this.pgMod!.PGlite({
      dataDir,
      wasmModule: this.cachedWasmModule,
      fsBundle: this.cachedFsBundle,
    });
    await instance.waitReady;
    this.db = instance;

    if (options.initialSql) {
      await this.execute(options.initialSql, { allowDestructive: false });
    }

    const quota = await estimateStorageQuota();
    this.persistence = idbOk
      ? {
          mode: 'indexeddb',
          persistent: true,
          label: `IndexedDB native PGlite (${dataDir})`,
          ...quota,
        }
      : {
          mode: 'memory-volatile',
          persistent: false,
          label: 'MemoryFS (volatile)',
          warning: 'IndexedDB unavailable; changes will be lost on reload unless exported.',
          ...quota,
        };

    options.onLog?.('success', `PGlite ${PGLITE_VERSION} ready (${this.persistence.label}).`);
    return this.getPersistenceStatus();
  }

  public isOpen(): boolean {
    return this.db !== null;
  }

  public getPersistenceStatus(): DatabasePersistenceStatus {
    return { ...this.persistence };
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.execQueue;
    let release!: () => void;
    this.execQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn, fn).finally(() => release());
  }

  public async execute(sql: string, options: DatabaseQueryOptions = {}): Promise<DatabaseQueryResult> {
    return this.runSerialized(async () => {
      const t0 = performance.now();
      if (!this.db) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          truncated: false,
          error: 'PGlite database is not open.',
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
        const check = validateReadOnlySql(sql, 'postgresql');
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
          // Real PostgreSQL engine-level read-only enforcement (#63) in addition to syntactic guard.
          await this.db.exec('SET default_transaction_read_only = on;');
          enabledNativeReadOnly = true;
        }
        let res: PGliteResult;
        if (options.params && options.params.length > 0) {
          res = await this.db.query(sql, options.params);
        } else {
          const list = await this.db.exec(sql);
          res = list[list.length - 1] ?? { rows: [], fields: [] };
        }
        const allRows = Array.isArray(res.rows) ? res.rows : [];
        const totalRows = allRows.length;
        const offset = Math.max(0, options.offset ?? 0);
        const sliced = allRows.slice(offset, offset + maxRows);
        const columns =
          res.fields && res.fields.length > 0
            ? res.fields.map((f) => f.name)
            : sliced.length > 0
              ? Object.keys(sliced[0])
              : [];
        return {
          ok: true,
          columns,
          rows: sliced,
          rowCount: sliced.length,
          totalRows,
          rowsAffected: res.affectedRows ?? 0,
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
      } finally {
        if (enabledNativeReadOnly && this.db) {
          try {
            await this.db.exec('SET default_transaction_read_only = off;');
          } catch {
            // Ignore teardown error if connection closed or inside aborted transaction
          }
        }
      }
    });
  }

  public async transaction<T>(
    fn: (exec: (sql: string, params?: unknown[]) => Promise<DatabaseQueryResult>) => Promise<T>,
  ): Promise<T> {
    return this.runSerialized(async () => {
      if (!this.db) throw new DatabaseError('PGlite database is not open.', 'DB_NOT_OPEN', { engineId: this.id });
      return this.db.transaction(async (tx) => {
        return fn(async (sql, params) => {
          const t0 = performance.now();
          try {
            const res = await tx.query(sql, params);
            const rows = res.rows || [];
            const columns = res.fields?.map((f) => f.name) ?? (rows[0] ? Object.keys(rows[0]) : []);
            return {
              ok: true,
              columns,
              rows,
              rowCount: rows.length,
              rowsAffected: res.affectedRows ?? 0,
              durationMs: Math.round(performance.now() - t0),
              truncated: false,
              statementType: classifySqlStatement(sql),
            };
          } catch (err) {
            throw new DatabaseError(err instanceof Error ? err.message : String(err), 'DB_QUERY_FAILED', {
              engineId: this.id,
              cause: err,
            });
          }
        });
      });
    });
  }

  public cancel(): void {
    this.cancelled = true;
  }

  public async inspectSchema(): Promise<DatabaseSchemaInfo> {
    if (!this.db) throw new DatabaseError('PGlite database is not open.', 'DB_NOT_OPEN', { engineId: this.id });
    const tRes = await this.execute(
      `SELECT table_schema, table_name, table_type
       FROM information_schema.tables
       WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
       ORDER BY table_type, table_schema, table_name;`,
      { readOnly: true },
    );

    const tables: DatabaseTableInfo[] = [];
    const views: DatabaseTableInfo[] = [];

    for (const row of tRes.rows) {
      const schema = String(row.table_schema || 'public');
      const name = String(row.table_name || '');
      const isView = String(row.table_type || '').toUpperCase().includes('VIEW');
      const qName = `${quoteSqlIdentifier(schema, 'postgresql')}.${quoteSqlIdentifier(name, 'postgresql')}`;

      const colRes = await this.db.query(
        `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position;`,
        [schema, name],
      );

      const conRes = await this.db.query(
        `SELECT tc.constraint_name, tc.constraint_type, kcu.column_name
         FROM information_schema.table_constraints tc
         LEFT JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         WHERE tc.table_schema = $1 AND tc.table_name = $2;`,
        [schema, name],
      );
      const fkRes = await this.db.query(
        `SELECT
           c.conname AS constraint_name,
           sa.attname AS source_column,
           rn.nspname AS target_schema,
           rt.relname AS target_table,
           ta.attname AS target_column
         FROM pg_constraint c
         JOIN pg_class st ON st.oid = c.conrelid
         JOIN pg_namespace sn ON sn.oid = st.relnamespace
         JOIN pg_class rt ON rt.oid = c.confrelid
         JOIN pg_namespace rn ON rn.oid = rt.relnamespace
         JOIN pg_attribute sa ON sa.attrelid = st.oid AND sa.attnum = ANY(c.conkey)
         JOIN pg_attribute ta ON ta.attrelid = rt.oid AND ta.attnum = ANY(c.confkey)
         WHERE c.contype = 'f' AND sn.nspname = $1 AND st.relname = $2
           AND array_position(c.conkey, sa.attnum) = array_position(c.confkey, ta.attnum);`,
        [schema, name],
      ).catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
      const pkSet = new Set(
        conRes.rows
          .filter((r) => String(r.constraint_type) === 'PRIMARY KEY')
          .map((r) => String(r.column_name || '')),
      );

      const columns: DatabaseColumnInfo[] = colRes.rows.map((c) => ({
        name: String(c.column_name || ''),
        type: String(c.data_type || ''),
        nullable: String(c.is_nullable) === 'YES',
        primaryKey: pkSet.has(String(c.column_name || '')),
        defaultValue: c.column_default !== null && c.column_default !== undefined ? String(c.column_default) : null,
      }));

      const nonFkConstraints: DatabaseConstraintInfo[] = conRes.rows
        .filter((c) => String(c.constraint_type) !== 'FOREIGN KEY')
        .map((c) => ({
          name: String(c.constraint_name || ''),
          tableName: name,
          type: (['PRIMARY KEY', 'UNIQUE', 'CHECK'].includes(String(c.constraint_type))
            ? String(c.constraint_type)
            : 'UNKNOWN') as DatabaseConstraintInfo['type'],
          detail: c.column_name ? String(c.column_name) : undefined,
        }));
      const fkConstraints: DatabaseConstraintInfo[] = fkRes.rows.map((fk) => ({
        name: String(fk.constraint_name || ''),
        tableName: name,
        type: 'FOREIGN KEY',
        detail: `${String(fk.source_column || '')} -> ${String(fk.target_table || '')}(${String(fk.target_column || '')})`,
      }));
      const constraints: DatabaseConstraintInfo[] = [...nonFkConstraints, ...fkConstraints];

      const idxRes = await this.db.query(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2;`,
        [schema, name],
      );
      const indexes: DatabaseIndexInfo[] = idxRes.rows.map((ix) => ({
        name: String(ix.indexname || ''),
        tableName: name,
        unique: /\bUNIQUE\b/i.test(String(ix.indexdef || '')),
        columns: [],
        sql: String(ix.indexdef || ''),
      }));

      let rowCount: number | undefined;
      try {
        const cnt = await this.db.query(`SELECT COUNT(*)::int AS cnt FROM ${qName};`);
        rowCount = Number(cnt.rows[0]?.cnt ?? 0);
      } catch {}

      const info: DatabaseTableInfo = { schema, name, type: isView ? 'view' : 'table', rowCount, columns, indexes, constraints };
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
    const lines: string[] = ['-- GB Coder PGlite (PostgreSQL) SQL Dump', 'BEGIN;'];
    for (const t of schema.tables) {
      const qTable = `${quoteSqlIdentifier(t.schema, 'postgresql')}.${quoteSqlIdentifier(t.name, 'postgresql')}`;
      const colDefs = t.columns
        .map((c) => `${quoteSqlIdentifier(c.name, 'postgresql')} ${c.type || 'text'}${c.nullable ? '' : ' NOT NULL'}`)
        .join(', ');
      lines.push(`CREATE TABLE IF NOT EXISTS ${qTable} (${colDefs});`);
      const data = await this.execute(`SELECT * FROM ${qTable};`, { readOnly: true, maxRows: MAX_QUERY_ROWS });
      for (const r of data.rows) {
        const cols = data.columns.map((c) => quoteSqlIdentifier(c, 'postgresql')).join(', ');
        const vals = data.columns.map((c) => escapeSqlLiteral(r[c])).join(', ');
        lines.push(`INSERT INTO ${qTable} (${cols}) VALUES (${vals});`);
      }
    }
    lines.push('COMMIT;');
    return `${lines.join('\n')}\n`;
  }

  public async importCsv(tableName: string, csvText: string, options?: { replace?: boolean }): Promise<DatabaseQueryResult> {
    const parsed = parseCsvText(csvText);
    if (parsed.columns.length === 0) {
      return { ok: false, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, error: 'CSV is empty.' };
    }
    const qTable = quoteSqlIdentifier(tableName, 'postgresql');
    const colDefs = parsed.columns.map((c) => `${quoteSqlIdentifier(c, 'postgresql')} TEXT`).join(', ');
    await this.transaction(async (exec) => {
      if (options?.replace) await exec(`DROP TABLE IF EXISTS ${qTable};`);
      await exec(`CREATE TABLE IF NOT EXISTS ${qTable} (${colDefs});`);
      const colList = parsed.columns.map((c) => quoteSqlIdentifier(c, 'postgresql')).join(', ');
      const placeholders = parsed.columns.map((_, i) => `$${i + 1}`).join(', ');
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
    const qTable = quoteSqlIdentifier(tableName, 'postgresql');
    const colDefs = columns.map((c) => `${quoteSqlIdentifier(c, 'postgresql')} TEXT`).join(', ');
    await this.transaction(async (exec) => {
      if (options?.replace) await exec(`DROP TABLE IF EXISTS ${qTable};`);
      await exec(`CREATE TABLE IF NOT EXISTS ${qTable} (${colDefs});`);
      const colList = columns.map((c) => quoteSqlIdentifier(c, 'postgresql')).join(', ');
      const placeholders = columns.map((_, i) => `$${i + 1}`).join(', ');
      for (const row of rows) {
        const vals = columns.map((c) => {
          const v = row[c];
          if (v === undefined || v === null) return null;
          return typeof v === 'object' ? JSON.stringify(v) : String(v);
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
      try { await this.db.close(); } catch {}
      this.db = null;
    }
  }

  public dispose(): void {
    if (this.db) {
      void this.db.close().catch(() => {});
      this.db = null;
    }
    this.cancelled = false;
  }
}

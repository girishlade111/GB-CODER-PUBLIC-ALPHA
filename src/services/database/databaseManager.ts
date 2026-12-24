import { redactNativeOutput } from '../nativeRuntime/security';
import { defaultRuntimeRegistry } from '../runtime/runtimeCatalog';
import { resourceScheduler } from '../runtime/runtimeScheduler';
import {
  DatabaseError,
  type DatabaseAdapter,
  type DatabaseEngineId,
  type DatabaseExportResult,
  type DatabaseHistoryEntry,
  type DatabaseMigration,
  type DatabaseMigrationResult,
  type DatabasePersistenceStatus,
  type DatabaseQueryOptions,
  type DatabaseQueryResult,
  type DatabaseRecordMeta,
  type DatabaseSchemaInfo,
  type DatabaseSnapshotRecord,
  type SqlDialect,
} from './contracts';
import {
  computeSha256Hex,
  MAX_IMPORT_FILE_BYTES,
  serializeRowsToCsv,
} from './manifest';
import {
  DatabasePersistenceStore,
  defaultDatabasePersistenceStore,
} from './storage';

/**
 * Shared Browser Database Manager (MR-11).
 *
 * Orchestrates lazy adapter loading, project-scoped persistence & isolation,
 * query execution, history, timing, destructive-operation safeguards,
 * migrations, snapshots, backup/restore, import/export, and ResourceScheduler
 * accounting. Zero remote database fallback.
 */

export interface DatabaseManagerState {
  projectId: string | null;
  databases: DatabaseRecordMeta[];
  activeDatabaseId: string | null;
  activeEngineId: DatabaseEngineId | null;
  persistence: DatabasePersistenceStatus | null;
  schema: DatabaseSchemaInfo | null;
  history: DatabaseHistoryEntry[];
  snapshots: DatabaseSnapshotRecord[];
  lastResult: DatabaseQueryResult | null;
  isBusy: boolean;
  statusMessage: string;
  error: string | null;
}

const DIALECT_BY_ENGINE: Record<DatabaseEngineId, SqlDialect> = {
  'sqlite-wasm': 'sqlite',
  pglite: 'postgresql',
  'duckdb-wasm': 'duckdb',
};

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function createDatabaseAdapter(engineId: DatabaseEngineId): Promise<DatabaseAdapter> {
  switch (engineId) {
    case 'sqlite-wasm': {
      const { SqliteWasmAdapter } = await import('./adapters/sqliteAdapter');
      return new SqliteWasmAdapter();
    }
    case 'pglite': {
      const { PGliteAdapter } = await import('./adapters/pgliteAdapter');
      return new PGliteAdapter();
    }
    case 'duckdb-wasm': {
      const { DuckDbWasmAdapter } = await import('./adapters/duckdbAdapter');
      return new DuckDbWasmAdapter();
    }
  }
}

export class DatabaseManager {
  private readonly store: DatabasePersistenceStore;
  private activeAdapter: DatabaseAdapter | null = null;
  private activeSchedulerSessionId: string | null = null;
  private sessionGen = 0;
  private listeners = new Set<() => void>();
  private state: DatabaseManagerState = {
    projectId: null,
    databases: [],
    activeDatabaseId: null,
    activeEngineId: null,
    persistence: null,
    schema: null,
    history: [],
    snapshots: [],
    lastResult: null,
    isBusy: false,
    statusMessage: 'Idle',
    error: null,
  };

  constructor(store: DatabasePersistenceStore = defaultDatabasePersistenceStore) {
    this.store = store;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public getState = (): DatabaseManagerState => this.state;

  public getActiveAdapter(): DatabaseAdapter | null {
    return this.activeAdapter;
  }

  public getSessionGeneration(): number {
    return this.sessionGen;
  }

  private patch(partial: Partial<DatabaseManagerState>): void {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      try { listener(); } catch {}
    }
  }

  private releaseScheduler(): void {
    if (this.activeSchedulerSessionId) {
      resourceScheduler.release(this.activeSchedulerSessionId);
      this.activeSchedulerSessionId = null;
    }
  }

  public async attachProject(projectId: string): Promise<DatabaseRecordMeta[]> {
    const gen = ++this.sessionGen;
    if (this.state.projectId !== projectId) {
      await this.closeActive();
    }
    const databases = await this.store.listMetaByProject(projectId);
    const history = await this.store.listHistory(projectId);
    if (gen !== this.sessionGen) return databases;
    this.patch({
      projectId,
      databases,
      history,
      activeDatabaseId: null,
      activeEngineId: null,
      persistence: null,
      schema: null,
      snapshots: [],
      lastResult: null,
      error: null,
      statusMessage: databases.length ? `${databases.length} database(s) available` : 'No databases in project',
    });
    return databases;
  }

  public async createDatabase(options: {
    projectId: string;
    name: string;
    engineId: DatabaseEngineId;
    initialSql?: string;
    preferPersistent?: boolean;
    openAfterCreate?: boolean;
  }): Promise<DatabaseRecordMeta> {
    const cleanName = String(options.name || '').trim();
    if (!cleanName || cleanName.length > 64 || /[\\/\0]/.test(cleanName)) {
      throw new DatabaseError(`Invalid database name: "${options.name}"`, 'DB_POLICY_BLOCKED', {
        engineId: options.engineId,
      });
    }
    const now = Date.now();
    const meta: DatabaseRecordMeta = {
      id: makeId('db'),
      projectId: options.projectId,
      name: cleanName,
      engineId: options.engineId,
      dialect: DIALECT_BY_ENGINE[options.engineId],
      persistenceMode: options.engineId === 'duckdb-wasm' ? 'memory-with-idb-snapshots' : 'indexeddb',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    };
    await this.store.saveMeta(meta);
    const databases = await this.store.listMetaByProject(options.projectId);
    this.patch({ projectId: options.projectId, databases, error: null });

    if (options.openAfterCreate !== false) {
      await this.openDatabase(meta.id, {
        initialSql: options.initialSql,
        preferPersistent: options.preferPersistent,
      });
    }
    return meta;
  }

  public async openDatabase(
    databaseId: string,
    options?: { initialSql?: string; preferPersistent?: boolean; initialBytes?: Uint8Array },
  ): Promise<DatabasePersistenceStatus> {
    const meta = await this.store.getMeta(databaseId);
    if (!meta) {
      throw new DatabaseError(`Database "${databaseId}" not found.`, 'DB_NOT_OPEN');
    }
    if (this.state.projectId && meta.projectId !== this.state.projectId) {
      throw new DatabaseError(
        'Cross-project database access denied (project isolation policy).',
        'DB_POLICY_BLOCKED',
        { engineId: meta.engineId },
      );
    }

    await this.closeActive();
    const gen = ++this.sessionGen;
    this.patch({ isBusy: true, error: null, statusMessage: `Opening ${meta.name} (${meta.engineId})...` });

    const descriptor = defaultRuntimeRegistry.get(meta.engineId);
    const schedId = `db-${meta.id}`;
    if (descriptor) {
      try {
        resourceScheduler.acquire(schedId, meta.projectId, descriptor);
        this.activeSchedulerSessionId = schedId;
      } catch {
        // Proceed cleanly without blocking if caller uses standalone DatabaseManager
      }
    }

    try {
      const adapter = await createDatabaseAdapter(meta.engineId);
      if (gen !== this.sessionGen) {
        try { adapter.dispose(); } catch {}
        this.releaseScheduler();
        return { mode: 'memory-volatile', persistent: false, label: 'Cancelled' };
      }
      const persistence = await adapter.open({
        projectId: meta.projectId,
        databaseId: meta.id,
        databaseName: meta.name,
        preferPersistent: options?.preferPersistent ?? true,
        initialSql: options?.initialSql,
        initialBytes: options?.initialBytes,
        onProgress: (label) => {
          if (gen === this.sessionGen) this.patch({ statusMessage: label });
        },
      });
      if (gen !== this.sessionGen) {
        try { await adapter.close(); } catch {}
        this.releaseScheduler();
        return persistence;
      }

      this.activeAdapter = adapter;
      const updatedMeta: DatabaseRecordMeta = {
        ...meta,
        persistenceMode: persistence.mode,
        lastOpenedAt: Date.now(),
        updatedAt: Date.now(),
      };
      await this.store.saveMeta(updatedMeta);
      const [databases, schema, snapshots, history] = await Promise.all([
        this.store.listMetaByProject(meta.projectId),
        adapter.inspectSchema(),
        this.store.listSnapshots(meta.id),
        this.store.listHistory(meta.projectId, meta.id),
      ]);
      if (gen !== this.sessionGen) return persistence;
      this.patch({
        projectId: meta.projectId,
        databases,
        activeDatabaseId: meta.id,
        activeEngineId: meta.engineId,
        persistence,
        schema,
        snapshots,
        history,
        isBusy: false,
        statusMessage: `${meta.name} ready (${persistence.label})`,
      });
      return persistence;
    } catch (err) {
      if (gen === this.sessionGen) {
        this.releaseScheduler();
        const msg = redactNativeOutput(err instanceof Error ? err.message : String(err));
        this.patch({ isBusy: false, error: msg, statusMessage: 'Database open failed' });
      }
      throw err;
    }
  }

  public async renameDatabase(databaseId: string, newName: string): Promise<DatabaseRecordMeta> {
    const clean = String(newName || '').trim();
    if (!clean || clean.length > 64 || /[\\/\0]/.test(clean)) {
      throw new DatabaseError(`Invalid database name: "${newName}"`, 'DB_POLICY_BLOCKED');
    }
    const meta = await this.store.getMeta(databaseId);
    if (!meta) throw new DatabaseError(`Database "${databaseId}" not found.`, 'DB_NOT_OPEN');
    const updated: DatabaseRecordMeta = { ...meta, name: clean, updatedAt: Date.now() };
    await this.store.saveMeta(updated);
    const databases = await this.store.listMetaByProject(meta.projectId);
    this.patch({ databases });
    return updated;
  }

  public async duplicateDatabase(databaseId: string, newName: string): Promise<DatabaseRecordMeta> {
    const source = await this.store.getMeta(databaseId);
    if (!source) throw new DatabaseError(`Database "${databaseId}" not found.`, 'DB_NOT_OPEN');
    const bytes = await this.store.loadBinaryBlob(databaseId);
    const dup = await this.createDatabase({
      projectId: source.projectId,
      name: newName,
      engineId: source.engineId,
      openAfterCreate: false,
    });
    if (bytes) {
      await this.store.saveBinaryBlob(dup.id, bytes);
    }
    const databases = await this.store.listMetaByProject(source.projectId);
    this.patch({ databases });
    return dup;
  }

  public async deleteDatabase(databaseId: string, options: { confirmed: boolean }): Promise<void> {
    if (!options?.confirmed) {
      throw new DatabaseError(
        'Deleting a database requires explicit confirmation ({ confirmed: true }).',
        'DB_DESTRUCTIVE_BLOCKED',
      );
    }
    const meta = await this.store.getMeta(databaseId);
    if (!meta) return;
    if (this.state.activeDatabaseId === databaseId) {
      await this.closeActive();
    }
    await this.store.deleteDatabaseArtifacts(databaseId);
    const databases = await this.store.listMetaByProject(meta.projectId);
    this.patch({
      databases,
      activeDatabaseId: this.state.activeDatabaseId === databaseId ? null : this.state.activeDatabaseId,
      activeEngineId: this.state.activeDatabaseId === databaseId ? null : this.state.activeEngineId,
      schema: this.state.activeDatabaseId === databaseId ? null : this.state.schema,
      persistence: this.state.activeDatabaseId === databaseId ? null : this.state.persistence,
      statusMessage: `Deleted database "${meta.name}"`,
    });
  }

  public async execute(sql: string, options?: DatabaseQueryOptions): Promise<DatabaseQueryResult> {
    if (!this.activeAdapter || !this.state.activeDatabaseId || !this.state.projectId || !this.state.activeEngineId) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: 0,
        truncated: false,
        error: 'No active database is open.',
        errorCode: 'DB_NOT_OPEN',
      };
    }

    const gen = this.sessionGen;
    const ownerProjectId = this.state.projectId;
    const ownerDatabaseId = this.state.activeDatabaseId;
    const ownerEngineId = this.state.activeEngineId;
    const adapter = this.activeAdapter;

    this.patch({ isBusy: true, error: null, statusMessage: 'Running query...' });
    const res = await adapter.execute(sql, options);
    const safeError = res.error ? redactNativeOutput(res.error) : undefined;
    const finalRes: DatabaseQueryResult = { ...res, error: safeError };

    const entry: DatabaseHistoryEntry = {
      id: makeId('qh'),
      databaseId: ownerDatabaseId,
      projectId: ownerProjectId,
      engineId: ownerEngineId,
      sql: sql.slice(0, 4000),
      ok: finalRes.ok,
      rowCount: finalRes.rowCount,
      durationMs: finalRes.durationMs,
      error: safeError,
      executedAt: Date.now(),
    };
    await this.store.appendHistory(entry).catch(() => {});

    // Guard against project or database switching while query was executing.
    if (gen !== this.sessionGen || this.state.projectId !== ownerProjectId || this.state.activeDatabaseId !== ownerDatabaseId) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: finalRes.durationMs,
        truncated: false,
        error: 'Query discarded because the active project or database changed.',
        errorCode: 'DB_QUERY_CANCELLED',
      };
    }

    if (
      finalRes.ok &&
      finalRes.statementType &&
      adapter.persist &&
      /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|RENAME|REPLACE|TRUNCATE|IMPORT_CSV|IMPORT_JSON)$/.test(finalRes.statementType)
    ) {
      try { await adapter.persist(); } catch {}
    }

    let nextSchema = this.state.schema;
    if (
      finalRes.ok &&
      finalRes.statementType &&
      /^(CREATE|ALTER|DROP|RENAME|IMPORT_CSV|IMPORT_JSON)$/.test(finalRes.statementType)
    ) {
      try { nextSchema = await adapter.inspectSchema(); } catch {}
    }
    const history = await this.store.listHistory(ownerProjectId, ownerDatabaseId).catch(() => [entry, ...this.state.history]);

    if (gen !== this.sessionGen) {
      return {
        ok: false,
        columns: [],
        rows: [],
        rowCount: 0,
        durationMs: finalRes.durationMs,
        truncated: false,
        error: 'Query discarded because the active project or database changed.',
        errorCode: 'DB_QUERY_CANCELLED',
      };
    }

    this.patch({
      isBusy: false,
      lastResult: finalRes,
      schema: nextSchema,
      history,
      persistence: adapter.getPersistenceStatus(),
      error: finalRes.ok ? null : safeError || 'Query failed.',
      statusMessage: finalRes.ok
        ? `${finalRes.rowCount} row(s) in ${finalRes.durationMs}ms`
        : 'Query error',
    });
    return finalRes;
  }

  public cancelQuery(): void {
    this.activeAdapter?.cancel();
    this.patch({ isBusy: false, statusMessage: 'Query cancellation requested' });
  }

  public async refreshSchema(): Promise<DatabaseSchemaInfo | null> {
    if (!this.activeAdapter) return null;
    const gen = this.sessionGen;
    const schema = await this.activeAdapter.inspectSchema();
    if (gen !== this.sessionGen) return null;
    this.patch({ schema });
    return schema;
  }

  public async runMigrations(migrations: DatabaseMigration[]): Promise<DatabaseMigrationResult> {
    if (!this.activeAdapter || !this.state.activeDatabaseId || !this.state.projectId) {
      throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    }
    const existing = await this.store.listMigrations(this.state.activeDatabaseId);
    const doneSet = new Set(existing.map((e) => e.migrationId));
    const applied: string[] = [];
    const skipped: string[] = [];

    for (const mig of migrations) {
      if (doneSet.has(mig.id)) {
        skipped.push(mig.id);
        continue;
      }
      try {
        await this.activeAdapter.transaction(async (exec) => {
          const r = await exec(mig.upSql);
          if (!r.ok) {
            throw new DatabaseError(r.error || `Migration ${mig.id} failed.`, 'DB_QUERY_FAILED');
          }
        });
        await this.store.recordMigration({
          key: `${this.state.activeDatabaseId}:${mig.id}`,
          databaseId: this.state.activeDatabaseId,
          projectId: this.state.projectId,
          migrationId: mig.id,
          checksum: mig.checksum ?? (await computeSha256Hex(mig.upSql)),
          appliedAt: Date.now(),
        });
        applied.push(mig.id);
      } catch (err) {
        return {
          applied,
          skipped,
          failed: { id: mig.id, error: err instanceof Error ? err.message : String(err) },
        };
      }
    }
    if (this.activeAdapter.persist) await this.activeAdapter.persist();
    await this.refreshSchema();
    return { applied, skipped };
  }

  public async createSnapshot(label: string): Promise<DatabaseSnapshotRecord> {
    if (!this.activeAdapter || !this.state.activeDatabaseId || !this.state.projectId || !this.state.activeEngineId) {
      throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    }
    let snap: DatabaseSnapshotRecord;
    if (this.activeAdapter.exportBinary) {
      const bytes = await this.activeAdapter.exportBinary();
      snap = {
        id: makeId('snap'),
        databaseId: this.state.activeDatabaseId,
        projectId: this.state.projectId,
        engineId: this.state.activeEngineId,
        label: label || `Snapshot ${new Date().toISOString()}`,
        format: 'sqlite-binary',
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
        createdAt: Date.now(),
        payloadBase64: DatabasePersistenceStore.encodeBytes(bytes),
      };
    } else {
      const dump = await this.activeAdapter.exportSqlDump();
      const bytes = new TextEncoder().encode(dump);
      snap = {
        id: makeId('snap'),
        databaseId: this.state.activeDatabaseId,
        projectId: this.state.projectId,
        engineId: this.state.activeEngineId,
        label: label || `Snapshot ${new Date().toISOString()}`,
        format: 'sql-dump',
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
        createdAt: Date.now(),
        payloadText: dump,
      };
    }
    await this.store.saveSnapshot(snap);
    const snapshots = await this.store.listSnapshots(this.state.activeDatabaseId);
    this.patch({ snapshots, statusMessage: `Snapshot "${snap.label}" saved` });
    return snap;
  }

  public async restoreSnapshot(snapshotId: string, options: { confirmed: boolean }): Promise<void> {
    if (!options?.confirmed) {
      throw new DatabaseError('Restoring a snapshot overwrites current data; confirm explicitly.', 'DB_DESTRUCTIVE_BLOCKED');
    }
    if (!this.activeAdapter) throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    const snap = await this.store.getSnapshot(snapshotId);
    if (!snap) throw new DatabaseError(`Snapshot "${snapshotId}" not found.`, 'DB_CORRUPT_BACKUP');

    if (snap.format === 'sqlite-binary' && snap.payloadBase64 && this.activeAdapter.importBinary) {
      const bytes = DatabasePersistenceStore.decodeBytes(snap.payloadBase64);
      const sha = await computeSha256Hex(bytes);
      if (sha !== snap.sha256) {
        throw new DatabaseError('Snapshot SHA-256 integrity check failed.', 'DB_CORRUPT_BACKUP');
      }
      await this.activeAdapter.importBinary(bytes);
    } else if (snap.format === 'sql-dump' && snap.payloadText) {
      const bytes = new TextEncoder().encode(snap.payloadText);
      const sha = await computeSha256Hex(bytes);
      if (sha !== snap.sha256) {
        throw new DatabaseError('Snapshot SHA-256 integrity check failed.', 'DB_CORRUPT_BACKUP');
      }
      await this.activeAdapter.execute(snap.payloadText, { allowDestructive: true });
    } else {
      throw new DatabaseError('Unsupported snapshot format for active engine.', 'DB_UNSUPPORTED_OPERATION');
    }
    await this.refreshSchema();
    this.patch({ statusMessage: `Restored snapshot "${snap.label}"` });
  }

  public async deleteSnapshot(snapshotId: string): Promise<void> {
    const snap = await this.store.getSnapshot(snapshotId);
    if (!snap) return;
    if (this.state.projectId && snap.projectId !== this.state.projectId) {
      throw new DatabaseError(
        'Cross-project snapshot deletion denied (project isolation policy).',
        'DB_POLICY_BLOCKED',
      );
    }
    await this.store.deleteSnapshot(snapshotId);
    const snapshots = this.state.activeDatabaseId
      ? await this.store.listSnapshots(this.state.activeDatabaseId)
      : [];
    this.patch({ snapshots, statusMessage: `Deleted snapshot "${snap.label}"` });
  }

  public async exportDatabase(format: 'sql-dump' | 'sqlite-binary' | 'csv' | 'json', tableName?: string): Promise<DatabaseExportResult> {
    if (!this.activeAdapter) throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    if (format === 'sqlite-binary') {
      if (!this.activeAdapter.exportBinary) {
        throw new DatabaseError('Active engine does not support SQLite binary export.', 'DB_UNSUPPORTED_OPERATION');
      }
      const bytes = await this.activeAdapter.exportBinary();
      return {
        format,
        filename: `${this.state.activeDatabaseId || 'database'}.sqlite`,
        mimeType: 'application/x-sqlite3',
        bytes,
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
      };
    }
    if (format === 'sql-dump') {
      const text = await this.activeAdapter.exportSqlDump();
      const bytes = new TextEncoder().encode(text);
      return {
        format,
        filename: `${this.state.activeDatabaseId || 'database'}.sql`,
        mimeType: 'application/sql',
        text,
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
      };
    }
    if (!tableName) {
      throw new DatabaseError('CSV/JSON export requires a tableName.', 'DB_UNSUPPORTED_OPERATION');
    }
    const q = tableName.replace(/"/g, '""');
    const res = await this.activeAdapter.execute(`SELECT * FROM "${q}";`, { readOnly: true });
    if (!res.ok) throw new DatabaseError(res.error || 'Export query failed.', 'DB_QUERY_FAILED');
    if (format === 'csv') {
      const text = serializeRowsToCsv(res.columns, res.rows);
      const bytes = new TextEncoder().encode(text);
      return {
        format,
        filename: `${tableName}.csv`,
        mimeType: 'text/csv',
        text,
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
      };
    }
    const text = JSON.stringify(res.rows, null, 2);
    const bytes = new TextEncoder().encode(text);
    return {
      format,
      filename: `${tableName}.json`,
      mimeType: 'application/json',
      text,
      sizeBytes: bytes.byteLength,
      sha256: await computeSha256Hex(bytes),
    };
  }

  public async importFileData(options: {
    kind: 'csv' | 'json' | 'sql' | 'sqlite-binary' | 'parquet';
    tableName?: string;
    text?: string;
    bytes?: Uint8Array;
    filename?: string;
    replace?: boolean;
  }): Promise<DatabaseQueryResult> {
    if (!this.activeAdapter) throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    const size = options.bytes?.byteLength ?? options.text?.length ?? 0;
    if (size > MAX_IMPORT_FILE_BYTES) {
      throw new DatabaseError(`Import exceeds ${MAX_IMPORT_FILE_BYTES / (1024 * 1024)} MB safety limit.`, 'DB_QUOTA_EXCEEDED');
    }

    let res: DatabaseQueryResult;
    if (options.kind === 'sqlite-binary') {
      if (!options.bytes || !this.activeAdapter.importBinary) {
        throw new DatabaseError('SQLite binary import requires sqlite-wasm and file bytes.', 'DB_UNSUPPORTED_OPERATION');
      }
      await this.activeAdapter.importBinary(options.bytes);
      res = { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, statementType: 'IMPORT_SQLITE' };
    } else if (options.kind === 'parquet') {
      if (!options.bytes || !this.activeAdapter.registerFile) {
        throw new DatabaseError('Parquet import requires duckdb-wasm and file bytes.', 'DB_UNSUPPORTED_OPERATION');
      }
      const fname = options.filename || `import_${Date.now()}.parquet`;
      await this.activeAdapter.registerFile(fname, options.bytes);
      const tname = (options.tableName || 'imported_parquet').replace(/"/g, '""');
      res = await this.activeAdapter.execute(
        `CREATE OR REPLACE TABLE "${tname}" AS SELECT * FROM read_parquet('${fname}');`,
        { allowDestructive: true },
      );
    } else if (options.kind === 'csv') {
      res = await this.activeAdapter.importCsv(options.tableName || 'imported_csv', options.text || '', {
        replace: options.replace,
      });
    } else if (options.kind === 'json') {
      const parsed = JSON.parse(options.text || '[]') as Array<Record<string, unknown>>;
      res = await this.activeAdapter.importJson(options.tableName || 'imported_json', parsed, {
        replace: options.replace,
      });
    } else {
      res = await this.activeAdapter.execute(options.text || '', { allowDestructive: Boolean(options.replace) });
    }
    await this.refreshSchema();
    this.patch({ lastResult: res });
    return res;
  }

  public async closeActive(): Promise<void> {
    this.sessionGen += 1;
    if (this.activeAdapter) {
      try { this.activeAdapter.cancel(); } catch {}
      try { await this.activeAdapter.close(); } catch {}
      this.activeAdapter = null;
    }
    this.releaseScheduler();
    this.patch({
      activeDatabaseId: null,
      activeEngineId: null,
      persistence: null,
      schema: null,
      lastResult: null,
      isBusy: false,
      statusMessage: 'Disconnected',
    });
  }
}

export const defaultDatabaseManager = new DatabaseManager();

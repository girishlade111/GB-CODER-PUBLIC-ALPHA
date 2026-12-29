import { isGuestProjectId } from '../guest/guestIdentity';
import {
  abortActiveExperimentForClose,
  getActiveExperimentForDatabase,
} from '../dataTools/databaseLab';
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
  escapeSqlLiteral,
  MAX_IMPORT_FILE_BYTES,
  quoteSqlIdentifier,
  serializeRowsToCsv,
} from './manifest';
import {
  acquireDatabaseCrossTabLock,
  isDatabaseLockedByAnotherTab,
  type CrossTabDbLease,
} from './crossTabLock';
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

let virtualImportSeq = 0;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function generateInternalVirtualFileName(extension: string): string {
  const cleanExt = String(extension || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
  virtualImportSeq += 1;
  let rand: string;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    rand = crypto.randomUUID().replace(/-/g, '');
  } else {
    rand = `${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
  }
  return `__gbc_import_${Date.now().toString(36)}_${virtualImportSeq}_${rand}.${cleanExt}`;
}

function generateInternalStagingTableName(): string {
  virtualImportSeq += 1;
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 10);
  return `__gbc_stage_${Date.now().toString(36)}_${virtualImportSeq}_${rand}`;
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function assertNoControlChars(value: string, label: string, engineId?: DatabaseEngineId): void {
  if (hasControlChars(value)) {
    throw new DatabaseError(`${label} contains forbidden control characters.`, 'DB_POLICY_BLOCKED', {
      engineId,
    });
  }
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
  private activeCrossTabLease: CrossTabDbLease | null = null;
  private activeSchedulerSessionId: string | null = null;
  private sessionGen = 0;
  private queryGen = 0;
  private opQueue: Promise<void> = Promise.resolve();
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

  private releaseCrossTabLease(): void {
    if (this.activeCrossTabLease) {
      try { this.activeCrossTabLease.release(); } catch {}
      this.activeCrossTabLease = null;
    }
  }

  private assertCrossTabWriteOwnership(engineId?: DatabaseEngineId): void {
    if (!this.state.persistence?.persistent) return;
    const lease = this.activeCrossTabLease;
    if (!lease) return;
    const check = lease.verifyOwnership();
    if (!check.ok) {
      throw new DatabaseError(
        check.reason || 'Cross-tab database lock ownership could not be verified. Write blocked to protect data.',
        'DB_POLICY_BLOCKED',
        { engineId },
      );
    }
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.opQueue;
    let release!: () => void;
    this.opQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn, fn).finally(() => release());
  }

  private assertAuthorizedProjectScope(engineId?: DatabaseEngineId): string {
    const activeProjectId = typeof this.state.projectId === 'string' ? this.state.projectId.trim() : '';
    if (!activeProjectId) {
      throw new DatabaseError(
        'No active project scope is attached (project isolation policy).',
        'DB_POLICY_BLOCKED',
        { engineId },
      );
    }
    return activeProjectId;
  }

  private assertProjectOwnership(
    ownerProjectId: string | null | undefined,
    authorizedProjectId: string,
    resourceLabel: string,
    engineId?: DatabaseEngineId,
  ): void {
    const owner = typeof ownerProjectId === 'string' ? ownerProjectId.trim() : '';
    if (!owner || owner !== authorizedProjectId) {
      throw new DatabaseError(
        `Cross-project ${resourceLabel} access denied (project isolation policy).`,
        'DB_POLICY_BLOCKED',
        { engineId },
      );
    }
  }

  public async attachProject(projectId: string): Promise<DatabaseRecordMeta[]> {
    if (this.state.projectId !== projectId) {
      await this.closeActive();
    }
    const gen = ++this.sessionGen;
    if (isGuestProjectId(projectId)) {
      this.patch({
        projectId,
        databases: [],
        history: [],
        activeDatabaseId: null,
        activeEngineId: null,
        persistence: null,
        schema: null,
        snapshots: [],
        lastResult: null,
        error: null,
        statusMessage: 'Guest session (in-memory only; persistent databases disabled)',
      });
      return [];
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
    const targetProjectId = String(options.projectId || '').trim();
    if (!targetProjectId) {
      throw new DatabaseError('Database creation requires a valid projectId.', 'DB_POLICY_BLOCKED', {
        engineId: options.engineId,
      });
    }
    if (isGuestProjectId(targetProjectId)) {
      throw new DatabaseError(
        'Disposable guest sessions cannot create persistent databases in browser storage.',
        'DB_POLICY_BLOCKED',
        { engineId: options.engineId },
      );
    }
    if (this.state.projectId && this.state.projectId !== targetProjectId) {
      throw new DatabaseError(
        'Cross-project database creation denied (project isolation policy).',
        'DB_POLICY_BLOCKED',
        { engineId: options.engineId },
      );
    }
    const cleanName = String(options.name || '').trim();
    if (!cleanName || cleanName.length > 64 || /[\\/\0]/.test(cleanName)) {
      throw new DatabaseError(`Invalid database name: "${options.name}"`, 'DB_POLICY_BLOCKED', {
        engineId: options.engineId,
      });
    }
    const existingList = await this.store.listMetaByProject(targetProjectId);
    if (existingList.some((m) => m.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new DatabaseError(`A database named "${cleanName}" already exists in this project.`, 'DB_POLICY_BLOCKED', {
        engineId: options.engineId,
      });
    }
    const now = Date.now();
    const meta: DatabaseRecordMeta = {
      id: makeId('db'),
      projectId: targetProjectId,
      name: cleanName,
      engineId: options.engineId,
      dialect: DIALECT_BY_ENGINE[options.engineId],
      persistenceMode: options.engineId === 'duckdb-wasm' ? 'memory-with-idb-snapshots' : 'indexeddb',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
    };
    await this.store.saveMeta(meta);
    const databases = await this.store.listMetaByProject(targetProjectId);
    if (this.state.projectId === targetProjectId) {
      this.patch({ databases, error: null });
    } else if (!this.state.projectId && options.openAfterCreate !== false) {
      this.patch({ projectId: targetProjectId, databases, error: null });
    }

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
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    const meta = await this.store.getMeta(databaseId);
    if (!meta) {
      throw new DatabaseError(`Database "${databaseId}" not found.`, 'DB_NOT_OPEN');
    }
    this.assertProjectOwnership(meta.projectId, authorizedProjectId, 'database', meta.engineId);

    await this.closeActive();
    const gen = ++this.sessionGen;
    this.patch({ isBusy: true, error: null, statusMessage: `Opening ${meta.name} (${meta.engineId})...` });

    const lease = await acquireDatabaseCrossTabLock(meta.projectId, meta.id);
    if (!lease.acquired) {
      if (gen === this.sessionGen) {
        const msg = lease.reason || 'Database is currently open in another browser tab.';
        this.patch({ isBusy: false, error: msg, statusMessage: 'Locked by another tab' });
      }
      throw new DatabaseError(
        lease.reason || 'Database is currently open in another browser tab.',
        'DB_POLICY_BLOCKED',
        { engineId: meta.engineId },
      );
    }
    if (gen !== this.sessionGen) {
      lease.release();
      return { mode: 'memory-volatile', persistent: false, label: 'Cancelled' };
    }
    this.activeCrossTabLease = lease;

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
        this.releaseCrossTabLease();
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
        this.releaseCrossTabLease();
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
        statusMessage:
          lease.mechanism === 'unavailable'
            ? `${meta.name} ready (${persistence.label}; cross-tab lock unavailable)`
            : lease.mechanism === 'local-storage-lease'
              ? `${meta.name} ready (${persistence.label}; fallback tab lock active)`
              : `${meta.name} ready (${persistence.label})`,
      });
      return persistence;
    } catch (err) {
      if (gen === this.sessionGen) {
        this.releaseCrossTabLease();
        this.releaseScheduler();
        const msg = redactNativeOutput(err instanceof Error ? err.message : String(err));
        this.patch({ isBusy: false, error: msg, statusMessage: 'Database open failed' });
      }
      throw err;
    }
  }

  public async renameDatabase(databaseId: string, newName: string): Promise<DatabaseRecordMeta> {
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    const gen = this.sessionGen;
    const clean = String(newName || '').trim();
    if (!clean || clean.length > 64 || /[\\/\0]/.test(clean)) {
      throw new DatabaseError(`Invalid database name: "${newName}"`, 'DB_POLICY_BLOCKED');
    }
    const meta = await this.store.getMeta(databaseId);
    if (!meta) throw new DatabaseError(`Database "${databaseId}" not found.`, 'DB_NOT_OPEN');
    this.assertProjectOwnership(meta.projectId, authorizedProjectId, 'database rename', meta.engineId);
    const siblings = await this.store.listMetaByProject(authorizedProjectId);
    if (siblings.some((m) => m.id !== databaseId && m.name.toLowerCase() === clean.toLowerCase())) {
      throw new DatabaseError(`A database named "${clean}" already exists in this project.`, 'DB_POLICY_BLOCKED', {
        engineId: meta.engineId,
      });
    }
    if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId) {
      throw new DatabaseError(
        'Database rename cancelled because the active project changed.',
        'DB_POLICY_BLOCKED',
        { engineId: meta.engineId },
      );
    }
    const updated: DatabaseRecordMeta = { ...meta, name: clean, updatedAt: Date.now() };
    await this.store.saveMeta(updated);
    const databases = await this.store.listMetaByProject(authorizedProjectId);
    if (gen === this.sessionGen && this.state.projectId === authorizedProjectId) {
      this.patch({ databases });
    }
    return updated;
  }

  public async duplicateDatabase(databaseId: string, newName: string): Promise<DatabaseRecordMeta> {
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    const gen = this.sessionGen;
    const source = await this.store.getMeta(databaseId);
    if (!source) throw new DatabaseError(`Database "${databaseId}" not found.`, 'DB_NOT_OPEN');
    this.assertProjectOwnership(source.projectId, authorizedProjectId, 'database duplication', source.engineId);
    if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId) {
      throw new DatabaseError(
        'Database duplication cancelled because the active project changed.',
        'DB_POLICY_BLOCKED',
        { engineId: source.engineId },
      );
    }
    const bytes = await this.store.loadBinaryBlob(databaseId);
    if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId) {
      throw new DatabaseError(
        'Database duplication cancelled because the active project changed.',
        'DB_POLICY_BLOCKED',
        { engineId: source.engineId },
      );
    }
    const dup = await this.createDatabase({
      projectId: authorizedProjectId,
      name: newName,
      engineId: source.engineId,
      openAfterCreate: false,
    });
    if (bytes) {
      await this.store.saveBinaryBlob(dup.id, bytes);
    }
    const databases = await this.store.listMetaByProject(authorizedProjectId);
    if (gen === this.sessionGen && this.state.projectId === authorizedProjectId) {
      this.patch({ databases });
    }
    return dup;
  }

  public async deleteDatabase(databaseId: string, options: { confirmed: boolean }): Promise<void> {
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    const gen = this.sessionGen;
    if (!options?.confirmed) {
      throw new DatabaseError(
        'Deleting a database requires explicit confirmation ({ confirmed: true }).',
        'DB_DESTRUCTIVE_BLOCKED',
      );
    }
    const meta = await this.store.getMeta(databaseId);
    if (!meta) return;
    this.assertProjectOwnership(meta.projectId, authorizedProjectId, 'database deletion', meta.engineId);
    if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId) {
      throw new DatabaseError(
        'Database deletion cancelled because the active project changed.',
        'DB_POLICY_BLOCKED',
        { engineId: meta.engineId },
      );
    }
    if (this.state.activeDatabaseId === databaseId) {
      await this.closeActive();
    } else if (await isDatabaseLockedByAnotherTab(authorizedProjectId, databaseId)) {
      throw new DatabaseError(
        'Cannot delete this database while it is open in another browser tab. Close it there first.',
        'DB_POLICY_BLOCKED',
        { engineId: meta.engineId },
      );
    }
    await this.store.deleteDatabaseArtifacts(databaseId);
    const databases = await this.store.listMetaByProject(authorizedProjectId);
    if (this.state.projectId === authorizedProjectId) {
      this.patch({
        databases,
        activeDatabaseId: this.state.activeDatabaseId === databaseId ? null : this.state.activeDatabaseId,
        activeEngineId: this.state.activeDatabaseId === databaseId ? null : this.state.activeEngineId,
        schema: this.state.activeDatabaseId === databaseId ? null : this.state.schema,
        persistence: this.state.activeDatabaseId === databaseId ? null : this.state.persistence,
        statusMessage: `Deleted database "${meta.name}"`,
      });
    }
  }

  public async execute(sql: string, options?: DatabaseQueryOptions): Promise<DatabaseQueryResult> {
    return this.runSerialized(async () => {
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
      const qGen = ++this.queryGen;
      const ownerProjectId = this.state.projectId;
      const ownerDatabaseId = this.state.activeDatabaseId;
      const ownerEngineId = this.state.activeEngineId;
      const adapter = this.activeAdapter;

      const activeExp = getActiveExperimentForDatabase(ownerProjectId, ownerDatabaseId);
      if (activeExp) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          truncated: false,
          error: `A Database Lab experiment on "${activeExp.tableName}" is active for this database. Roll back or end the experiment before running ordinary queries or writes.`,
          errorCode: 'DB_POLICY_BLOCKED',
        };
      }

      const isLikelyReadOnly =
        options?.readOnly === true ||
        /^\s*(SELECT|WITH|EXPLAIN|SHOW|DESCRIBE|VALUES)\b/i.test(sql);
      if (!isLikelyReadOnly) {
        this.assertCrossTabWriteOwnership(ownerEngineId);
      }

      this.patch({ isBusy: true, error: null, statusMessage: 'Running query...' });
      const res = await adapter.execute(sql, options);
      const safeError = res.error ? redactNativeOutput(res.error) : undefined;
      let finalRes: DatabaseQueryResult = { ...res, error: safeError };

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
      if (!isGuestProjectId(ownerProjectId)) {
        await this.store.appendHistory(entry).catch(() => {});
      }

      // Guard against project switch, database switch, or explicit cancellation while query ran.
      if (
        gen !== this.sessionGen ||
        qGen !== this.queryGen ||
        this.state.projectId !== ownerProjectId ||
        this.state.activeDatabaseId !== ownerDatabaseId
      ) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: finalRes.durationMs,
          truncated: false,
          error: 'Query discarded because the active project, database, or query state changed.',
          errorCode: 'DB_QUERY_CANCELLED',
        };
      }

      if (
        finalRes.ok &&
        !options?.readOnly &&
        !options?.skipPersist &&
        finalRes.statementType &&
        adapter.persist &&
        /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|RENAME|REPLACE|TRUNCATE|IMPORT_CSV|IMPORT_JSON)$/.test(finalRes.statementType)
      ) {
        try {
          this.assertCrossTabWriteOwnership(ownerEngineId);
          await adapter.persist();
        } catch (persistErr) {
          const pMsg = redactNativeOutput(persistErr instanceof Error ? persistErr.message : String(persistErr));
          const isQuota = /quota|storage.*full|QuotaExceededError/i.test(pMsg);
          finalRes = {
            ...finalRes,
            ok: false,
            error: `Query ran in memory, but persisting to IndexedDB failed: ${pMsg}`,
            errorCode: isQuota ? 'DB_QUOTA_EXCEEDED' : 'DB_QUERY_FAILED',
          };
        }
      }

      let nextSchema = this.state.schema;
      if (
        finalRes.ok &&
        finalRes.statementType &&
        /^(CREATE|ALTER|DROP|RENAME|IMPORT_CSV|IMPORT_JSON)$/.test(finalRes.statementType)
      ) {
        try { nextSchema = await adapter.inspectSchema(); } catch {}
      }
      const history = isGuestProjectId(ownerProjectId)
        ? this.state.history
        : await this.store.listHistory(ownerProjectId, ownerDatabaseId).catch(() => [entry, ...this.state.history]);

      if (gen !== this.sessionGen || qGen !== this.queryGen) {
        return {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: finalRes.durationMs,
          truncated: false,
          error: 'Query discarded because the active project, database, or query state changed.',
          errorCode: 'DB_QUERY_CANCELLED',
        };
      }

      this.patch({
        isBusy: false,
        lastResult: finalRes,
        schema: nextSchema,
        history,
        persistence: adapter.getPersistenceStatus(),
        error: finalRes.ok ? null : finalRes.error || 'Query failed.',
        statusMessage: finalRes.ok
          ? `${finalRes.rowCount} row(s) in ${finalRes.durationMs}ms`
          : 'Query error',
      });
      return finalRes;
    });
  }

  public cancelQuery(): void {
    this.queryGen += 1;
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
    const ownerProjectId = this.assertAuthorizedProjectScope();
    if (!this.activeAdapter || !this.state.activeDatabaseId) {
      throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    }
    const ownerDatabaseId = this.state.activeDatabaseId;
    const gen = this.sessionGen;
    const adapter = this.activeAdapter;
    if (getActiveExperimentForDatabase(ownerProjectId, ownerDatabaseId)) {
      throw new DatabaseError(
        'Cannot run migrations while a Database Lab experiment transaction is active.',
        'DB_POLICY_BLOCKED',
      );
    }
    const dbMeta = await this.store.getMeta(ownerDatabaseId);
    if (dbMeta) {
      this.assertProjectOwnership(dbMeta.projectId, ownerProjectId, 'database migration', dbMeta.engineId);
    }
    this.assertCrossTabWriteOwnership(dbMeta?.engineId ?? this.state.activeEngineId ?? undefined);
    const existing = await this.store.listMigrations(ownerDatabaseId);
    const doneSet = new Set(existing.map((e) => e.migrationId));
    const applied: string[] = [];
    const skipped: string[] = [];

    for (const mig of migrations) {
      if (gen !== this.sessionGen || this.state.projectId !== ownerProjectId || this.state.activeDatabaseId !== ownerDatabaseId) {
        return {
          applied,
          skipped,
          failed: { id: mig.id, error: 'Migration aborted because the active project or database changed.' },
        };
      }
      if (doneSet.has(mig.id)) {
        skipped.push(mig.id);
        continue;
      }
      try {
        await adapter.transaction(async (exec) => {
          const r = await exec(mig.upSql);
          if (!r.ok) {
            throw new DatabaseError(r.error || `Migration ${mig.id} failed.`, 'DB_QUERY_FAILED');
          }
        });
        await this.store.recordMigration({
          key: `${ownerDatabaseId}:${mig.id}`,
          databaseId: ownerDatabaseId,
          projectId: ownerProjectId,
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
    if (gen === this.sessionGen && this.state.projectId === ownerProjectId && this.state.activeDatabaseId === ownerDatabaseId) {
      this.assertCrossTabWriteOwnership(dbMeta?.engineId ?? this.state.activeEngineId ?? undefined);
      if (adapter.persist) await adapter.persist();
      await this.refreshSchema();
    }
    return { applied, skipped };
  }

  public async createSnapshot(label: string): Promise<DatabaseSnapshotRecord> {
    const ownerProjectId = this.assertAuthorizedProjectScope();
    if (!this.activeAdapter || !this.state.activeDatabaseId || !this.state.activeEngineId) {
      throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    }
    const ownerDatabaseId = this.state.activeDatabaseId;
    const ownerEngineId = this.state.activeEngineId;
    const gen = this.sessionGen;
    const adapter = this.activeAdapter;
    if (getActiveExperimentForDatabase(ownerProjectId, ownerDatabaseId)) {
      throw new DatabaseError(
        'Cannot import data while a Database Lab experiment transaction is active.',
        'DB_POLICY_BLOCKED',
      );
    }
    let snap: DatabaseSnapshotRecord;
    if (adapter.exportBinary) {
      const bytes = await adapter.exportBinary();
      snap = {
        id: makeId('snap'),
        databaseId: ownerDatabaseId,
        projectId: ownerProjectId,
        engineId: ownerEngineId,
        label: label || `Snapshot ${new Date().toISOString()}`,
        format: 'sqlite-binary',
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
        createdAt: Date.now(),
        payloadBase64: DatabasePersistenceStore.encodeBytes(bytes),
      };
    } else {
      const dump = await adapter.exportSqlDump();
      const bytes = new TextEncoder().encode(dump);
      snap = {
        id: makeId('snap'),
        databaseId: ownerDatabaseId,
        projectId: ownerProjectId,
        engineId: ownerEngineId,
        label: label || `Snapshot ${new Date().toISOString()}`,
        format: 'sql-dump',
        sizeBytes: bytes.byteLength,
        sha256: await computeSha256Hex(bytes),
        createdAt: Date.now(),
        payloadText: dump,
      };
    }
    if (gen !== this.sessionGen || this.state.projectId !== ownerProjectId || this.state.activeDatabaseId !== ownerDatabaseId) {
      throw new DatabaseError(
        'Snapshot creation cancelled because the active project or database changed.',
        'DB_POLICY_BLOCKED',
        { engineId: ownerEngineId },
      );
    }
    await this.store.saveSnapshot(snap);
    const snapshots = await this.store.listSnapshots(ownerDatabaseId);
    if (gen === this.sessionGen && this.state.projectId === ownerProjectId && this.state.activeDatabaseId === ownerDatabaseId) {
      this.patch({ snapshots, statusMessage: `Snapshot "${snap.label}" saved` });
    }
    return snap;
  }

  public async restoreSnapshot(snapshotId: string, options: { confirmed: boolean }): Promise<void> {
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    if (!options?.confirmed) {
      throw new DatabaseError('Restoring a snapshot overwrites current data; confirm explicitly.', 'DB_DESTRUCTIVE_BLOCKED');
    }
    if (!this.activeAdapter || !this.state.activeDatabaseId || !this.state.activeEngineId) {
      throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    }
    const targetDatabaseId = this.state.activeDatabaseId;
    const targetEngineId = this.state.activeEngineId;
    const gen = this.sessionGen;
    const adapter = this.activeAdapter;
    if (getActiveExperimentForDatabase(authorizedProjectId, targetDatabaseId)) {
      throw new DatabaseError(
        'Cannot restore a snapshot while a Database Lab experiment transaction is active.',
        'DB_POLICY_BLOCKED',
      );
    }

    const targetMeta = await this.store.getMeta(targetDatabaseId);
    if (targetMeta) {
      this.assertProjectOwnership(targetMeta.projectId, authorizedProjectId, 'destination database', targetMeta.engineId);
    }
    const snap = await this.store.getSnapshot(snapshotId);
    if (!snap) throw new DatabaseError(`Snapshot "${snapshotId}" not found.`, 'DB_CORRUPT_BACKUP');
    this.assertProjectOwnership(snap.projectId, authorizedProjectId, 'snapshot restore', snap.engineId);
    if (snap.engineId !== targetEngineId) {
      throw new DatabaseError(
        `Snapshot engine "${snap.engineId}" does not match active database engine "${targetEngineId}".`,
        'DB_UNSUPPORTED_OPERATION',
        { engineId: targetEngineId },
      );
    }
    if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId || this.state.activeDatabaseId !== targetDatabaseId) {
      throw new DatabaseError(
        'Snapshot restore cancelled because the active project or database changed.',
        'DB_POLICY_BLOCKED',
        { engineId: targetEngineId },
      );
    }

    if (snap.format === 'sqlite-binary' && snap.payloadBase64 && adapter.importBinary) {
      const bytes = DatabasePersistenceStore.decodeBytes(snap.payloadBase64);
      const sha = await computeSha256Hex(bytes);
      if (sha !== snap.sha256) {
        throw new DatabaseError('Snapshot SHA-256 integrity check failed.', 'DB_CORRUPT_BACKUP');
      }
      if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId || this.state.activeDatabaseId !== targetDatabaseId) {
        throw new DatabaseError('Snapshot restore cancelled because the active project or database changed.', 'DB_POLICY_BLOCKED');
      }
      this.assertCrossTabWriteOwnership(targetEngineId);
      await adapter.importBinary(bytes);
    } else if (snap.format === 'sql-dump' && snap.payloadText) {
      const bytes = new TextEncoder().encode(snap.payloadText);
      const sha = await computeSha256Hex(bytes);
      if (sha !== snap.sha256) {
        throw new DatabaseError('Snapshot SHA-256 integrity check failed.', 'DB_CORRUPT_BACKUP');
      }
      if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId || this.state.activeDatabaseId !== targetDatabaseId) {
        throw new DatabaseError('Snapshot restore cancelled because the active project or database changed.', 'DB_POLICY_BLOCKED');
      }
      this.assertCrossTabWriteOwnership(targetEngineId);
      await adapter.execute(snap.payloadText, { allowDestructive: true });
    } else {
      throw new DatabaseError('Unsupported snapshot format for active engine.', 'DB_UNSUPPORTED_OPERATION');
    }
    if (gen === this.sessionGen && this.state.projectId === authorizedProjectId && this.state.activeDatabaseId === targetDatabaseId) {
      await this.refreshSchema();
      this.patch({ statusMessage: `Restored snapshot "${snap.label}"` });
    }
  }

  public async deleteSnapshot(snapshotId: string): Promise<void> {
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    const gen = this.sessionGen;
    const snap = await this.store.getSnapshot(snapshotId);
    if (!snap) return;
    this.assertProjectOwnership(snap.projectId, authorizedProjectId, 'snapshot deletion', snap.engineId);
    if (gen !== this.sessionGen || this.state.projectId !== authorizedProjectId) {
      throw new DatabaseError(
        'Snapshot deletion cancelled because the active project changed.',
        'DB_POLICY_BLOCKED',
        { engineId: snap.engineId },
      );
    }
    await this.store.deleteSnapshot(snapshotId);
    const snapshots =
      this.state.projectId === authorizedProjectId && this.state.activeDatabaseId
        ? await this.store.listSnapshots(this.state.activeDatabaseId)
        : [];
    if (this.state.projectId === authorizedProjectId) {
      this.patch({ snapshots, statusMessage: `Deleted snapshot "${snap.label}"` });
    }
  }

  public async listAppliedMigrations(databaseId?: string): Promise<Array<{ migrationId: string; checksum?: string; appliedAt: number }>> {
    const authorizedProjectId = this.assertAuthorizedProjectScope();
    const targetId = databaseId || this.state.activeDatabaseId;
    if (!targetId) return [];
    const meta = await this.store.getMeta(targetId);
    if (meta) {
      this.assertProjectOwnership(meta.projectId, authorizedProjectId, 'migration list', meta.engineId);
    }
    const recs = await this.store.listMigrations(targetId);
    return recs.map((r) => ({ migrationId: r.migrationId, checksum: r.checksum, appliedAt: r.appliedAt }));
  }

  public async exportDatabase(
    format: 'sql-dump' | 'sqlite-binary' | 'csv' | 'json',
    tableName?: string,
    options?: { formulaSafe?: boolean },
  ): Promise<DatabaseExportResult> {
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
    const dialect = this.state.activeEngineId ? DIALECT_BY_ENGINE[this.state.activeEngineId] : 'sqlite';
    const q = quoteSqlIdentifier(tableName, dialect);
    const res = await this.activeAdapter.execute(`SELECT * FROM ${q};`, { readOnly: true, skipPersist: true });
    if (!res.ok) throw new DatabaseError(res.error || 'Export query failed.', 'DB_QUERY_FAILED');
    if (format === 'csv') {
      const text = serializeRowsToCsv(res.columns, res.rows, { formulaSafe: options?.formulaSafe });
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
    const ownerProjectId = this.assertAuthorizedProjectScope();
    if (!this.activeAdapter || !this.state.activeDatabaseId || !this.state.activeEngineId) {
      throw new DatabaseError('No active database is open.', 'DB_NOT_OPEN');
    }
    const ownerDatabaseId = this.state.activeDatabaseId;
    const ownerEngineId = this.state.activeEngineId;
    const gen = this.sessionGen;
    const adapter = this.activeAdapter;
    if (getActiveExperimentForDatabase(ownerProjectId, ownerDatabaseId)) {
      throw new DatabaseError(
        'Cannot import data while a Database Lab experiment transaction is active.',
        'DB_POLICY_BLOCKED',
      );
    }
    const ownerMeta = await this.store.getMeta(ownerDatabaseId);
    if (ownerMeta) {
      this.assertProjectOwnership(ownerMeta.projectId, ownerProjectId, 'database import', ownerMeta.engineId);
    }
    this.assertCrossTabWriteOwnership(ownerEngineId);
    const size = options.bytes?.byteLength ?? options.text?.length ?? 0;
    if (size > MAX_IMPORT_FILE_BYTES) {
      throw new DatabaseError(`Import exceeds ${MAX_IMPORT_FILE_BYTES / (1024 * 1024)} MB safety limit.`, 'DB_QUOTA_EXCEEDED');
    }
    if (typeof options.filename === 'string') {
      assertNoControlChars(options.filename, 'Import filename', ownerEngineId);
    }

    let res: DatabaseQueryResult;
    if (options.kind === 'sqlite-binary') {
      if (!options.bytes || !adapter.importBinary) {
        throw new DatabaseError('SQLite binary import requires sqlite-wasm and file bytes.', 'DB_UNSUPPORTED_OPERATION');
      }
      await adapter.importBinary(options.bytes);
      res = { ok: true, columns: [], rows: [], rowCount: 0, durationMs: 0, truncated: false, statementType: 'IMPORT_SQLITE' };
    } else if (options.kind === 'parquet') {
      if (!options.bytes || !adapter.registerFile) {
        throw new DatabaseError('Parquet import requires duckdb-wasm and file bytes.', 'DB_UNSUPPORTED_OPERATION');
      }
      const rawTableName = (options.tableName || 'imported_parquet').trim();
      const dialect = DIALECT_BY_ENGINE[ownerEngineId] || 'duckdb';
      let qTable: string;
      try {
        qTable = quoteSqlIdentifier(rawTableName, dialect);
      } catch (err) {
        throw new DatabaseError(
          err instanceof Error ? err.message : 'Invalid target table name.',
          'DB_POLICY_BLOCKED',
          { engineId: ownerEngineId },
        );
      }

      // Check existing table collision before mutating anything.
      let tableExists = false;
      try {
        const schema = await adapter.inspectSchema();
        const lowerTarget = rawTableName.toLowerCase();
        tableExists = schema.tables.some((t) => t.name.toLowerCase() === lowerTarget);
      } catch {
        // Proceed conservatively (non-destructive CREATE TABLE fails safely if collision occurs).
      }
      if (tableExists && !options.replace) {
        res = {
          ok: false,
          columns: [],
          rows: [],
          rowCount: 0,
          durationMs: 0,
          truncated: false,
          error: `Table "${rawTableName}" already exists. Explicit replacement confirmation is required to overwrite it.`,
          errorCode: 'DB_DESTRUCTIVE_BLOCKED',
          statementType: 'IMPORT_PARQUET',
        };
      } else {
        // Never pass user-controlled filename into virtual FS registration or SQL.
        const virtualName = generateInternalVirtualFileName('parquet');
        const literalPath = escapeSqlLiteral(virtualName);
        await adapter.registerFile(virtualName, options.bytes);
        try {
          if (tableExists && options.replace) {
            // Stage into a fresh table first so failed imports never destroy the existing table.
            const stagingName = generateInternalStagingTableName();
            const qStaging = quoteSqlIdentifier(stagingName, dialect);
            const stageRes = await adapter.execute(
              `CREATE TABLE ${qStaging} AS SELECT * FROM read_parquet(${literalPath});`,
              { allowDestructive: false },
            );
            if (!stageRes.ok) {
              res = stageRes;
            } else {
              if (
                gen !== this.sessionGen ||
                this.state.projectId !== ownerProjectId ||
                this.state.activeDatabaseId !== ownerDatabaseId
              ) {
                try {
                  await adapter.execute(`DROP TABLE IF EXISTS ${qStaging};`, { allowDestructive: true });
                } catch {
                  // Ignore staging cleanup error
                }
                throw new DatabaseError(
                  'Parquet import cancelled because the active project or database changed.',
                  'DB_POLICY_BLOCKED',
                  { engineId: ownerEngineId },
                );
              }
              try {
                await adapter.transaction(async (exec) => {
                  const dropRes = await exec(`DROP TABLE ${qTable};`);
                  if (!dropRes.ok) {
                    throw new DatabaseError(dropRes.error || 'Failed to replace existing table.', 'DB_QUERY_FAILED');
                  }
                  const renameRes = await exec(`ALTER TABLE ${qStaging} RENAME TO ${qTable};`);
                  if (!renameRes.ok) {
                    throw new DatabaseError(renameRes.error || 'Failed to promote staged Parquet table.', 'DB_QUERY_FAILED');
                  }
                });
                res = { ...stageRes, statementType: 'IMPORT_PARQUET' };
              } catch (swapErr) {
                try {
                  await adapter.execute(`DROP TABLE IF EXISTS ${qStaging};`, { allowDestructive: true });
                } catch {
                  // Ignore staging cleanup error
                }
                res = {
                  ok: false,
                  columns: [],
                  rows: [],
                  rowCount: 0,
                  durationMs: stageRes.durationMs,
                  truncated: false,
                  error: redactNativeOutput(swapErr instanceof Error ? swapErr.message : String(swapErr)),
                  errorCode: 'DB_QUERY_FAILED',
                  statementType: 'IMPORT_PARQUET',
                };
              }
            }
          } else {
            res = await adapter.execute(
              `CREATE TABLE ${qTable} AS SELECT * FROM read_parquet(${literalPath});`,
              { allowDestructive: false },
            );
            if (res.ok) res = { ...res, statementType: 'IMPORT_PARQUET' };
          }
        } finally {
          if (typeof adapter.dropFile === 'function') {
            await adapter.dropFile(virtualName);
          }
        }
      }
    } else if (options.kind === 'csv') {
      res = await adapter.importCsv(options.tableName || 'imported_csv', options.text || '', {
        replace: options.replace,
      });
    } else if (options.kind === 'json') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(options.text || '[]');
      } catch (parseErr) {
        throw new DatabaseError(
          `Invalid JSON import payload: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
          'DB_CORRUPT_BACKUP',
          { engineId: ownerEngineId },
        );
      }
      if (!Array.isArray(parsed)) {
        throw new DatabaseError(
          'JSON import payload must be a JSON array of row objects.',
          'DB_CORRUPT_BACKUP',
          { engineId: ownerEngineId },
        );
      }
      res = await adapter.importJson(options.tableName || 'imported_json', parsed as Array<Record<string, unknown>>, {
        replace: options.replace,
      });
    } else {
      res = await adapter.execute(options.text || '', { allowDestructive: Boolean(options.replace) });
    }
    if (gen === this.sessionGen && this.state.projectId === ownerProjectId && this.state.activeDatabaseId === ownerDatabaseId) {
      if (res.ok && adapter.persist && (options.kind === 'parquet' || options.kind === 'csv' || options.kind === 'json' || options.kind === 'sql')) {
        try {
          await adapter.persist();
        } catch (persistErr) {
          const pMsg = redactNativeOutput(persistErr instanceof Error ? persistErr.message : String(persistErr));
          res = {
            ...res,
            ok: false,
            error: `Import succeeded in memory, but persisting to IndexedDB failed: ${pMsg}`,
            errorCode: /quota|storage.*full|QuotaExceededError/i.test(pMsg) ? 'DB_QUOTA_EXCEEDED' : 'DB_QUERY_FAILED',
          };
        }
      }
      await this.refreshSchema();
      this.patch({ lastResult: res, persistence: adapter.getPersistenceStatus() });
    }
    return res;
  }

  public async closeActive(): Promise<void> {
    this.sessionGen += 1;
    const closingProjectId = this.state.projectId;
    const closingDatabaseId = this.state.activeDatabaseId;
    let rollbackError: string | null = null;
    if (this.activeAdapter) {
      // Roll back any active Database Lab experiment BEFORE close() can call persist().
      // If rollback cannot be guaranteed, dispose() WITHOUT persisting so uncommitted
      // experimental rows never corrupt IndexedDB.
      const abortRes = await abortActiveExperimentForClose(
        closingProjectId,
        closingDatabaseId,
        this.activeAdapter,
      );
      try { this.activeAdapter.cancel(); } catch {}
      if (!abortRes.ok) {
        rollbackError = abortRes.error ?? 'Experiment rollback failed; closed without persisting.';
        try { this.activeAdapter.dispose(); } catch {}
      } else {
        try { await this.activeAdapter.close(); } catch {}
      }
      this.activeAdapter = null;
    }
    this.releaseCrossTabLease();
    this.releaseScheduler();
    this.patch({
      activeDatabaseId: null,
      activeEngineId: null,
      persistence: null,
      schema: null,
      lastResult: null,
      isBusy: false,
      error: rollbackError,
      statusMessage: rollbackError
        ? 'Disconnected without persisting (experiment rollback failed)'
        : 'Disconnected',
    });
  }
}

export const defaultDatabaseManager = new DatabaseManager();

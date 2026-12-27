/**
 * GB Coder MR-11: Browser-Based Database Development Environment Contracts.
 *
 * Strictly client-side. No remote database fallback, no TCP servers, no fake adapters.
 * All destructive operations require explicit confirmation flags.
 */

export type DatabaseEngineId = 'sqlite-wasm' | 'pglite' | 'duckdb-wasm';

export type SqlDialect = 'sqlite' | 'postgresql' | 'duckdb';

export type DatabasePersistenceMode =
  | 'opfs'
  | 'indexeddb'
  | 'memory-volatile'
  | 'memory-with-idb-snapshots';

export interface DatabasePersistenceStatus {
  mode: DatabasePersistenceMode;
  persistent: boolean;
  label: string;
  warning?: string;
  quotaBytes?: number;
  usageBytes?: number;
}

export interface DatabaseRecordMeta {
  id: string;
  projectId: string;
  name: string;
  engineId: DatabaseEngineId;
  dialect: SqlDialect;
  persistenceMode: DatabasePersistenceMode;
  createdAt: number;
  updatedAt: number;
  lastOpenedAt: number;
  sizeBytes?: number;
  readOnly?: boolean;
  schemaVersion?: number;
}

export interface DatabaseColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue?: string | null;
}

export interface DatabaseIndexInfo {
  name: string;
  tableName: string;
  unique: boolean;
  columns: string[];
  sql?: string;
}

export interface DatabaseConstraintInfo {
  name: string;
  tableName: string;
  type: 'PRIMARY KEY' | 'FOREIGN KEY' | 'UNIQUE' | 'CHECK' | 'NOT NULL' | 'UNKNOWN';
  detail?: string;
}

export interface DatabaseTableInfo {
  schema: string;
  name: string;
  type: 'table' | 'view';
  rowCount?: number;
  columns: DatabaseColumnInfo[];
  indexes: DatabaseIndexInfo[];
  constraints: DatabaseConstraintInfo[];
  sql?: string;
}

export interface DatabaseSchemaInfo {
  engineId: DatabaseEngineId;
  databaseName: string;
  tables: DatabaseTableInfo[];
  views: DatabaseTableInfo[];
  functions?: string[];
  extensions?: string[];
  inspectedAt: number;
}

export interface DatabaseQueryOptions {
  params?: unknown[];
  maxRows?: number;
  offset?: number;
  timeoutMs?: number;
  readOnly?: boolean;
  allowDestructive?: boolean;
  /** When true, skips auto-persisting uncommitted experimental writes to IndexedDB (#63). */
  skipPersist?: boolean;
}

export interface DatabaseQueryResult {
  ok: boolean;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  totalRows?: number;
  rowsAffected?: number;
  durationMs: number;
  truncated: boolean;
  statementType?: string;
  error?: string;
  errorCode?: DatabaseErrorCode;
}

export interface DatabaseHistoryEntry {
  id: string;
  databaseId: string;
  projectId: string;
  engineId: DatabaseEngineId;
  sql: string;
  ok: boolean;
  rowCount: number;
  durationMs: number;
  error?: string;
  executedAt: number;
}

export interface DatabaseMigration {
  id: string;
  name: string;
  upSql: string;
  downSql?: string;
  checksum?: string;
}

export interface DatabaseMigrationResult {
  applied: string[];
  skipped: string[];
  failed?: { id: string; error: string };
}

export interface DatabaseSnapshotRecord {
  id: string;
  databaseId: string;
  projectId: string;
  engineId: DatabaseEngineId;
  label: string;
  format: 'sqlite-binary' | 'sql-dump' | 'json-tables';
  sizeBytes: number;
  sha256: string;
  createdAt: number;
  payloadBase64?: string;
  payloadText?: string;
}

export interface DatabaseCapabilities {
  engineId: DatabaseEngineId;
  name: string;
  version: string;
  dialect: SqlDialect;
  license: string;
  persistentStorageModes: DatabasePersistenceMode[];
  supportsTransactions: boolean;
  supportsParameterizedQueries: boolean;
  supportsSchemaInspection: boolean;
  supportsInlineRecordEdit: boolean;
  supportsCancellation: boolean;
  supportsBinaryImportExport: boolean;
  supportsCsvImportExport: boolean;
  supportsJsonImportExport: boolean;
  supportsSqlDump: boolean;
  supportsParquet: boolean;
  supportsArrow: boolean;
  supportedExtensions: string[];
  limitations: string[];
}

export type DatabaseErrorCode =
  | 'DB_NOT_OPEN'
  | 'DB_QUERY_FAILED'
  | 'DB_QUERY_CANCELLED'
  | 'DB_TIMEOUT'
  | 'DB_DESTRUCTIVE_BLOCKED'
  | 'DB_QUOTA_EXCEEDED'
  | 'DB_CORRUPT_BACKUP'
  | 'DB_UNSUPPORTED_OPERATION'
  | 'DB_ASSET_INTEGRITY_FAILED'
  | 'DB_ASSET_FETCH_FAILED'
  | 'DB_POLICY_BLOCKED';

export class DatabaseError extends Error {
  public readonly code: DatabaseErrorCode;
  public readonly engineId?: DatabaseEngineId;
  public readonly recoverable: boolean;

  constructor(
    message: string,
    code: DatabaseErrorCode,
    options?: { engineId?: DatabaseEngineId; recoverable?: boolean; cause?: unknown },
  ) {
    super(message);
    this.name = 'DatabaseError';
    this.code = code;
    this.engineId = options?.engineId;
    this.recoverable = options?.recoverable ?? true;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface DatabaseOpenOptions {
  projectId: string;
  databaseId: string;
  databaseName: string;
  preferPersistent?: boolean;
  initialBytes?: Uint8Array;
  initialSql?: string;
  onLog?: (level: 'info' | 'warn' | 'error' | 'success', message: string) => void;
  onProgress?: (label: string) => void;
}

export interface DatabaseExportResult {
  format: 'sqlite-binary' | 'sql-dump' | 'csv' | 'json' | 'parquet' | 'arrow-ipc';
  filename: string;
  mimeType: string;
  bytes?: Uint8Array;
  text?: string;
  sizeBytes: number;
  sha256: string;
}

export interface DatabaseAdapter {
  readonly id: DatabaseEngineId;
  readonly capabilities: DatabaseCapabilities;
  open(options: DatabaseOpenOptions): Promise<DatabasePersistenceStatus>;
  isOpen(): boolean;
  getPersistenceStatus(): DatabasePersistenceStatus;
  execute(sql: string, options?: DatabaseQueryOptions): Promise<DatabaseQueryResult>;
  transaction<T>(fn: (exec: (sql: string, params?: unknown[]) => Promise<DatabaseQueryResult>) => Promise<T>): Promise<T>;
  cancel(): void;
  inspectSchema(): Promise<DatabaseSchemaInfo>;
  exportSqlDump(): Promise<string>;
  exportBinary?(): Promise<Uint8Array>;
  importBinary?(bytes: Uint8Array): Promise<void>;
  importCsv(tableName: string, csvText: string, options?: { replace?: boolean }): Promise<DatabaseQueryResult>;
  importJson(tableName: string, rows: Array<Record<string, unknown>>, options?: { replace?: boolean }): Promise<DatabaseQueryResult>;
  registerFile?(name: string, bytes: Uint8Array): Promise<void>;
  dropFile?(name: string): Promise<void>;
  persist?(): Promise<DatabasePersistenceStatus>;
  close(): Promise<void>;
  dispose(): void;
}

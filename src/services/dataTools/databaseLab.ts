/**
 * Local Database Lab service (#63).
 *
 * Reuses the existing Local Database Studio engines (`DatabaseManager` and
 * `sqlite-wasm` / `pglite` / `duckdb-wasm` adapters). Never creates a competing
 * database engine and never executes experimental writes directly against a
 * persisted production database without an active rollback transaction.
 */

import type { DatabaseAdapter, DatabaseEngineId, DatabaseQueryResult } from '../database/contracts';
import { quoteSqlIdentifier } from '../database/manifest';
import { isGuestProjectId } from '../guest/guestIdentity';
import { redactNativeOutput } from '../nativeRuntime/security';

export interface EngineIsolationCapability {
  engineId: DatabaseEngineId;
  nativeReadOnlyEnforcement: 'supported' | 'not-supported';
  readOnlyMechanism: string;
  supportsTransactions: boolean;
  supportsRollback: boolean;
  isolationStrategy: string;
  unsupportedNotes: string[];
}

export const DATABASE_ENGINE_ISOLATION_MATRIX: Record<DatabaseEngineId, EngineIsolationCapability> = {
  'sqlite-wasm': {
    engineId: 'sqlite-wasm',
    nativeReadOnlyEnforcement: 'supported',
    readOnlyMechanism: 'PRAGMA query_only = ON/OFF (plus syntactic guard)',
    supportsTransactions: true,
    supportsRollback: true,
    isolationStrategy: 'Active BEGIN TRANSACTION / ROLLBACK (plus optional binary snapshot copy before experiment)',
    unsupportedNotes: ['No multi-process locking; WASM assets require local cache or CDN reachability.'],
  },
  pglite: {
    engineId: 'pglite',
    nativeReadOnlyEnforcement: 'supported',
    readOnlyMechanism: 'SET default_transaction_read_only = on/off (plus syntactic guard)',
    supportsTransactions: true,
    supportsRollback: true,
    isolationStrategy: 'Active BEGIN / ROLLBACK transaction (never persisted until committed)',
    unsupportedNotes: ['No native C extensions outside bundled build; CDN/cached WASM required.'],
  },
  'duckdb-wasm': {
    engineId: 'duckdb-wasm',
    nativeReadOnlyEnforcement: 'not-supported',
    readOnlyMechanism: 'Syntactic guard only (no connection-level query_only pragma toggle in browser WASM)',
    supportsTransactions: true,
    supportsRollback: true,
    isolationStrategy: 'Disposable transaction + rollback or memory-only copy; do NOT treat syntactic guard as engine-level read-only',
    unsupportedNotes: ['Native engine-level read-only mode unavailable in standard DuckDB WASM session.'],
  },
};

export interface RowDiffModifiedEntry {
  key: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface RowDiffSummary {
  tableName: string;
  beforeCount: number;
  afterCount: number;
  addedRows: Array<Record<string, unknown>>;
  removedRows: Array<Record<string, unknown>>;
  modifiedRows?: RowDiffModifiedEntry[];
  changedCount: number;
  identical: boolean;
}

export interface DatabaseExperimentSession {
  id: string;
  projectId: string;
  databaseId: string;
  engineId: DatabaseEngineId;
  tableName: string;
  isGuest: boolean;
  startedAt: number;
  status: 'active' | 'rolled-back' | 'discarded' | 'error';
  inTransaction: boolean;
  baselineRows: Array<Record<string, unknown>>;
  latestRows: Array<Record<string, unknown>>;
  history: Array<{ sql: string; ok: boolean; rowCount: number; rowsAffected?: number; error?: string; at: number }>;
}

const GLOBAL_EXPERIMENTS_KEY = '__GBCODER_ACTIVE_DB_EXPERIMENTS__';
const activeExperiments: Map<string, DatabaseExperimentSession> = (() => {
  const g = globalThis as unknown as Record<string, Map<string, DatabaseExperimentSession> | undefined>;
  if (!(g[GLOBAL_EXPERIMENTS_KEY] instanceof Map)) {
    g[GLOBAL_EXPERIMENTS_KEY] = new Map<string, DatabaseExperimentSession>();
  }
  return g[GLOBAL_EXPERIMENTS_KEY]!;
})();
const startingProjects = new Set<string>();

export function clearErrorExperimentSession(projectId: string): boolean {
  const session = activeExperiments.get(projectId);
  if (session && session.status !== 'active') {
    activeExperiments.delete(projectId);
    return true;
  }
  return false;
}

export function getExperimentForProject(projectId: string): DatabaseExperimentSession | null {
  return activeExperiments.get(projectId) ?? null;
}

export function getActiveExperimentForDatabase(
  projectId: string | null | undefined,
  databaseId: string | null | undefined,
): DatabaseExperimentSession | null {
  if (!projectId || !databaseId) return null;
  const session = activeExperiments.get(projectId);
  if (!session || session.status !== 'active' || session.databaseId !== databaseId) return null;
  return session;
}

export function hasActiveDatabaseExperiment(
  projectId: string | null | undefined,
  databaseId?: string | null,
): boolean {
  if (!projectId) return false;
  const session = activeExperiments.get(projectId);
  if (!session || session.status !== 'active') return false;
  return databaseId ? session.databaseId === databaseId : true;
}

export interface AbortExperimentResult {
  hadExperiment: boolean;
  ok: boolean;
  error?: string;
}

/**
 * Safely aborts and clears any active Database Lab experiment on a project
 * before closing or switching databases so uncommitted experimental rows can
 * never be flushed to IndexedDB on adapter close().
 *
 * Returns `ok: false` if rollback fails or cannot be guaranteed; callers MUST
 * dispose the adapter WITHOUT calling persist() in that case.
 */
export async function abortActiveExperimentForClose(
  projectId: string | null | undefined,
  databaseId: string | null | undefined,
  adapter: DatabaseAdapter | null,
): Promise<AbortExperimentResult> {
  const session = getActiveExperimentForDatabase(projectId, databaseId);
  if (!session) return { hadExperiment: false, ok: true };
  if (!session.inTransaction) {
    session.status = 'discarded';
    activeExperiments.delete(session.projectId);
    return { hadExperiment: true, ok: true };
  }
  if (!adapter || adapter.id !== session.engineId) {
    session.status = 'error';
    const error = 'Cannot safely roll back active experiment because the database adapter is missing or mismatched.';
    return { hadExperiment: true, ok: false, error };
  }
  try {
    const rb = await adapter.execute('ROLLBACK;', { readOnly: false, allowDestructive: false, skipPersist: true });
    if (!rb.ok) {
      session.status = 'error';
      return {
        hadExperiment: true,
        ok: false,
        error: rb.error || 'Experiment rollback failed before close; skipped persisting uncommitted state.',
      };
    }
    session.inTransaction = false;
    session.status = 'discarded';
    activeExperiments.delete(session.projectId);
    return { hadExperiment: true, ok: true };
  } catch (err) {
    session.status = 'error';
    const msg = err instanceof Error ? err.message : String(err);
    return {
      hadExperiment: true,
      ok: false,
      error: `Experiment rollback threw before close (${msg}); skipped persisting uncommitted state.`,
    };
  }
}

export function clearGuestDatabaseExperiments(projectId: string, adapter?: DatabaseAdapter | null): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  const session = activeExperiments.get(projectId);
  activeExperiments.delete(projectId);
  if (session?.inTransaction && adapter && adapter.id === session.engineId) {
    void adapter.execute('ROLLBACK;', { readOnly: false, allowDestructive: false, skipPersist: true }).catch(() => {});
  }
}

function stableSerializeRow(row: Record<string, unknown>): string {
  const replacer = (_key: string, value: unknown): unknown => {
    if (typeof value === 'bigint') return { __bigint: value.toString() };
    if (value instanceof Uint8Array) return { __bytes: Array.from(value) };
    if (value instanceof Date) return { __date: value.toISOString() };
    return value;
  };
  const keys = Object.keys(row || {}).sort();
  const sorted: Record<string, unknown> = {};
  for (const k of keys) sorted[k] = row[k];
  return JSON.stringify(sorted, replacer);
}

export function diffTableRows(
  tableName: string,
  beforeRows: Array<Record<string, unknown>>,
  afterRows: Array<Record<string, unknown>>,
  primaryKeyCols?: string[],
): RowDiffSummary {
  const beforeSerialized = beforeRows.map(stableSerializeRow);
  const afterSerialized = afterRows.map(stableSerializeRow);

  // When reliable primary key column(s) are provided and unique on both sides, compute modified rows.
  if (primaryKeyCols && primaryKeyCols.length > 0) {
    const pkKey = (r: Record<string, unknown>) =>
      JSON.stringify(primaryKeyCols.map((c) => (typeof r[c] === 'bigint' ? r[c].toString() : r[c] ?? null)));
    const bMap = new Map<string, { row: Record<string, unknown>; ser: string }>();
    const aMap = new Map<string, { row: Record<string, unknown>; ser: string }>();
    let unique = true;
    for (let i = 0; i < beforeRows.length; i++) {
      const k = pkKey(beforeRows[i]);
      if (bMap.has(k)) { unique = false; break; }
      bMap.set(k, { row: beforeRows[i], ser: beforeSerialized[i] });
    }
    if (unique) {
      for (let i = 0; i < afterRows.length; i++) {
        const k = pkKey(afterRows[i]);
        if (aMap.has(k)) { unique = false; break; }
        aMap.set(k, { row: afterRows[i], ser: afterSerialized[i] });
      }
    }
    if (unique) {
      const addedRows: Array<Record<string, unknown>> = [];
      const removedRows: Array<Record<string, unknown>> = [];
      const modifiedRows: RowDiffModifiedEntry[] = [];
      for (const [k, bv] of bMap.entries()) {
        const av = aMap.get(k);
        if (!av) removedRows.push(bv.row);
        else if (bv.ser !== av.ser) modifiedRows.push({ key: k, before: bv.row, after: av.row });
      }
      for (const [k, av] of aMap.entries()) {
        if (!bMap.has(k)) addedRows.push(av.row);
      }
      const changedCount = addedRows.length + removedRows.length + modifiedRows.length;
      return {
        tableName,
        beforeCount: beforeRows.length,
        afterCount: afterRows.length,
        addedRows,
        removedRows,
        modifiedRows,
        changedCount,
        identical: changedCount === 0,
      };
    }
  }

  const beforeCounts = new Map<string, number>();
  for (const s of beforeSerialized) beforeCounts.set(s, (beforeCounts.get(s) ?? 0) + 1);
  const afterCounts = new Map<string, number>();
  for (const s of afterSerialized) afterCounts.set(s, (afterCounts.get(s) ?? 0) + 1);

  const removedRows: Array<Record<string, unknown>> = [];
  const addedRows: Array<Record<string, unknown>> = [];
  const tempAfter = new Map(afterCounts);
  for (let i = 0; i < beforeSerialized.length; i++) {
    const k = beforeSerialized[i];
    const left = tempAfter.get(k) ?? 0;
    if (left > 0) tempAfter.set(k, left - 1);
    else removedRows.push(beforeRows[i]);
  }
  const tempBefore = new Map(beforeCounts);
  for (let i = 0; i < afterSerialized.length; i++) {
    const k = afterSerialized[i];
    const left = tempBefore.get(k) ?? 0;
    if (left > 0) tempBefore.set(k, left - 1);
    else addedRows.push(afterRows[i]);
  }

  return {
    tableName,
    beforeCount: beforeRows.length,
    afterCount: afterRows.length,
    addedRows,
    removedRows,
    changedCount: addedRows.length + removedRows.length,
    identical: addedRows.length === 0 && removedRows.length === 0,
  };
}

export function exportSanitizedExperimentDiff(diff: RowDiffSummary): string {
  const safeJson = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      tableName: diff.tableName,
      beforeCount: diff.beforeCount,
      afterCount: diff.afterCount,
      changedCount: diff.changedCount,
      identical: diff.identical,
      addedCount: diff.addedRows.length,
      removedCount: diff.removedRows.length,
      modifiedCount: diff.modifiedRows?.length ?? 0,
      addedRows: diff.addedRows,
      removedRows: diff.removedRows,
      modifiedRows: diff.modifiedRows ?? [],
    },
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? `[BLOB ${v.byteLength}B]` : v),
    2,
  );
  return redactNativeOutput(safeJson);
}

function stripSqlNoise(sql: string): string {
  return (sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)?\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '"id"');
}

function validateExperimentSql(sql: string): { ok: boolean; error?: string } {
  const cleaned = stripSqlNoise(sql).trim();
  if (!cleaned) return { ok: false, error: 'SQL statement is empty.' };
  const parts = cleaned.split(';').map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    return { ok: false, error: 'Multi-statement SQL is blocked inside isolated Database Lab experiments. Run one statement at a time.' };
  }
  const stmt = parts[0];
  if (
    /^(COMMIT|END|ROLLBACK|RELEASE|SAVEPOINT|BEGIN|START\s+TRANSACTION|ATTACH|DETACH|VACUUM|CHECKPOINT|COPY|EXPORT|IMPORT|LOAD|INSTALL|CALL|DO|EXECUTE|PREPARE|DEALLOCATE|PRAGMA|SET|RESET)\b/i.test(stmt) ||
    /\b(PRAGMA\s+[A-Za-z_]|SET\s+(?:default_transaction_read_only|search_path|ROLE|SESSION|LOCAL)|ATTACH\s+DATABASE|EXPORT\s+DATABASE|IMPORT\s+DATABASE|COPY\s+\S[\s\S]*\s+TO\b)/i.test(stmt)
  ) {
    return { ok: false, error: 'Transaction-escape, file-I/O, pragma, or session-control SQL is blocked inside isolated Database Lab experiments. Use Rollback or End Experiment.' };
  }
  return { ok: true };
}

export async function startDatabaseExperiment(params: {
  projectId: string;
  ownerProjectId: string;
  databaseId: string;
  engineId: DatabaseEngineId;
  tableName: string;
  adapter: DatabaseAdapter;
}): Promise<{ ok: boolean; session?: DatabaseExperimentSession; error?: string }> {
  if (!params.projectId || params.ownerProjectId !== params.projectId) {
    return { ok: false, error: 'Cross-project database experiment denied (project ownership check).' };
  }
  if (startingProjects.has(params.projectId)) {
    return {
      ok: false,
      error: 'An experiment start request is already in progress for this project.',
    };
  }
  const existing = activeExperiments.get(params.projectId);
  if (existing && existing.status === 'active') {
    return {
      ok: false,
      error: `An experiment on "${existing.tableName}" is already active for this project. Roll it back before starting a new experiment.`,
    };
  }
  startingProjects.add(params.projectId);
  try {
    const cap = DATABASE_ENGINE_ISOLATION_MATRIX[params.engineId];
    const dialect = params.adapter.capabilities.dialect;
    const qTable = quoteSqlIdentifier(params.tableName, dialect);
    const baselineRes = await params.adapter.execute(`SELECT * FROM ${qTable} LIMIT 500;`, { readOnly: true, skipPersist: true });
    if (!baselineRes.ok) {
      return { ok: false, error: baselineRes.error ?? `Failed to snapshot table "${params.tableName}".` };
    }
    const beginSql = params.engineId === 'pglite' ? 'BEGIN;' : 'BEGIN TRANSACTION;';
    const beginRes = await params.adapter.execute(beginSql, { readOnly: false, allowDestructive: false, skipPersist: true });
    if (!beginRes.ok) {
      return { ok: false, error: beginRes.error ?? 'Failed to open isolated experiment transaction.' };
    }

    const session: DatabaseExperimentSession = {
      id: `exp-${Date.now().toString(36)}`,
      projectId: params.projectId,
      databaseId: params.databaseId,
      engineId: params.engineId,
      tableName: params.tableName,
      isGuest: isGuestProjectId(params.projectId),
      startedAt: Date.now(),
      status: 'active',
      inTransaction: cap.supportsTransactions,
      baselineRows: baselineRes.rows,
      latestRows: baselineRes.rows,
      history: [],
    };
    activeExperiments.set(params.projectId, session);
    return { ok: true, session };
  } finally {
    startingProjects.delete(params.projectId);
  }
}

export async function runExperimentQuery(params: {
  projectId: string;
  databaseId?: string;
  primaryKeyCols?: string[];
  adapter: DatabaseAdapter;
  sql: string;
}): Promise<{ ok: boolean; result?: DatabaseQueryResult; diff?: RowDiffSummary; error?: string }> {
  const session = activeExperiments.get(params.projectId);
  if (!session || session.status !== 'active' || !session.inTransaction) {
    return { ok: false, error: 'No active isolated database experiment for this project.' };
  }
  if (params.databaseId && params.databaseId !== session.databaseId) {
    return { ok: false, error: 'Active database does not match the database that owns this experiment.' };
  }
  if (params.adapter.id !== session.engineId) {
    return { ok: false, error: 'Active database adapter does not match the experiment engine.' };
  }
  const sqlCheck = validateExperimentSql(params.sql);
  if (!sqlCheck.ok) {
    return { ok: false, error: sqlCheck.error };
  }
  // Use SAVEPOINT on SQLite & PGlite so failed queries never poison the open transaction (PG 25P02).
  const useSavepoint = session.engineId === 'pglite' || session.engineId === 'sqlite-wasm';
  const spName = 'gbc_lab_stmt';
  if (useSavepoint) {
    await params.adapter.execute(`SAVEPOINT ${spName};`, { readOnly: false, allowDestructive: false, skipPersist: true });
  }
  const res = await params.adapter.execute(params.sql, { readOnly: false, allowDestructive: false, skipPersist: true });
  if (useSavepoint) {
    if (res.ok) {
      await params.adapter.execute(`RELEASE SAVEPOINT ${spName};`, { readOnly: false, allowDestructive: false, skipPersist: true });
    } else {
      await params.adapter.execute(`ROLLBACK TO SAVEPOINT ${spName};`, { readOnly: false, allowDestructive: false, skipPersist: true });
      await params.adapter.execute(`RELEASE SAVEPOINT ${spName};`, { readOnly: false, allowDestructive: false, skipPersist: true });
    }
  }
  session.history.unshift({
    sql: params.sql,
    ok: res.ok,
    rowCount: res.rowCount,
    rowsAffected: res.rowsAffected,
    error: res.error,
    at: Date.now(),
  });
  const qTable = quoteSqlIdentifier(session.tableName, params.adapter.capabilities.dialect);
  const afterRes = await params.adapter.execute(`SELECT * FROM ${qTable} LIMIT 500;`, { readOnly: true, skipPersist: true });
  if (afterRes.ok) {
    session.latestRows = afterRes.rows;
  }
  const diff = diffTableRows(session.tableName, session.baselineRows, session.latestRows, params.primaryKeyCols);
  return { ok: res.ok, result: res, diff, error: res.error };
}

export async function rollbackDatabaseExperiment(params: {
  projectId: string;
  databaseId?: string;
  primaryKeyCols?: string[];
  adapter: DatabaseAdapter;
}): Promise<{ ok: boolean; diff?: RowDiffSummary; error?: string }> {
  const session = activeExperiments.get(params.projectId);
  if (!session) return { ok: false, error: 'No experiment found for this project.' };
  if (params.databaseId && params.databaseId !== session.databaseId) {
    return { ok: false, error: 'Active database does not match the database that owns this experiment.' };
  }
  if (params.adapter.id !== session.engineId) {
    return { ok: false, error: 'Active database adapter does not match the experiment engine.' };
  }
  if (session.inTransaction) {
    const rb = await params.adapter.execute('ROLLBACK;', { readOnly: false, allowDestructive: false, skipPersist: true });
    if (!rb.ok) {
      session.status = 'error';
      return { ok: false, error: rb.error ?? 'Rollback failed.' };
    }
    session.inTransaction = false;
  }
  const qTable = quoteSqlIdentifier(session.tableName, params.adapter.capabilities.dialect);
  const verifyRes = await params.adapter.execute(`SELECT * FROM ${qTable} LIMIT 500;`, { readOnly: true, skipPersist: true });
  if (!verifyRes.ok) {
    session.status = 'error';
    return { ok: false, error: verifyRes.error ?? 'Failed to verify post-rollback records.' };
  }
  session.latestRows = verifyRes.rows;
  const diff = diffTableRows(session.tableName, session.baselineRows, session.latestRows, params.primaryKeyCols);
  if (!diff.identical) {
    session.status = 'error';
    return { ok: false, diff, error: 'Post-rollback records differed from baseline.' };
  }
  session.status = 'rolled-back';
  activeExperiments.delete(params.projectId);
  return { ok: true, diff };
}

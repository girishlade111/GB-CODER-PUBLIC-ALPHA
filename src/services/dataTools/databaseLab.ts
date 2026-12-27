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

export interface RowDiffSummary {
  tableName: string;
  beforeCount: number;
  afterCount: number;
  addedRows: Array<Record<string, unknown>>;
  removedRows: Array<Record<string, unknown>>;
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

const activeExperiments = new Map<string, DatabaseExperimentSession>();

export function getExperimentForProject(projectId: string): DatabaseExperimentSession | null {
  return activeExperiments.get(projectId) ?? null;
}

export function clearGuestDatabaseExperiments(projectId: string): void {
  if (!projectId || !isGuestProjectId(projectId)) return;
  activeExperiments.delete(projectId);
}

export function diffTableRows(
  tableName: string,
  beforeRows: Array<Record<string, unknown>>,
  afterRows: Array<Record<string, unknown>>,
): RowDiffSummary {
  const beforeSerialized = beforeRows.map((r) => JSON.stringify(r));
  const afterSerialized = afterRows.map((r) => JSON.stringify(r));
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

function stripSqlNoise(sql: string): string {
  return (sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function validateExperimentSql(sql: string): { ok: boolean; error?: string } {
  const cleaned = stripSqlNoise(sql).trim();
  if (!cleaned) return { ok: false, error: 'SQL statement is empty.' };
  const parts = cleaned.split(';').map((s) => s.trim()).filter(Boolean);
  if (parts.length > 1) {
    return { ok: false, error: 'Multi-statement SQL is blocked inside isolated Database Lab experiments. Run one statement at a time.' };
  }
  if (/^\s*(COMMIT|END|ROLLBACK|RELEASE|SAVEPOINT|ATTACH|DETACH|VACUUM)\b/i.test(cleaned)) {
    return { ok: false, error: 'Transaction-escape / file-attach SQL is blocked inside isolated Database Lab experiments. Use Rollback or End Experiment.' };
  }
  if (/\bPRAGMA\s+query_only\b|\bSET\s+default_transaction_read_only\b/i.test(cleaned)) {
    return { ok: false, error: 'Overriding read-only enforcement is blocked inside isolated Database Lab experiments.' };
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
}

export async function runExperimentQuery(params: {
  projectId: string;
  adapter: DatabaseAdapter;
  sql: string;
}): Promise<{ ok: boolean; result?: DatabaseQueryResult; diff?: RowDiffSummary; error?: string }> {
  const session = activeExperiments.get(params.projectId);
  if (!session || session.status !== 'active' || !session.inTransaction) {
    return { ok: false, error: 'No active isolated database experiment for this project.' };
  }
  const sqlCheck = validateExperimentSql(params.sql);
  if (!sqlCheck.ok) {
    return { ok: false, error: sqlCheck.error };
  }
  const res = await params.adapter.execute(params.sql, { readOnly: false, allowDestructive: false, skipPersist: true });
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
  const diff = diffTableRows(session.tableName, session.baselineRows, session.latestRows);
  return { ok: res.ok, result: res, diff, error: res.error };
}

export async function rollbackDatabaseExperiment(params: {
  projectId: string;
  adapter: DatabaseAdapter;
}): Promise<{ ok: boolean; diff?: RowDiffSummary; error?: string }> {
  const session = activeExperiments.get(params.projectId);
  if (!session) return { ok: false, error: 'No experiment found for this project.' };
  if (session.inTransaction) {
    const rb = await params.adapter.execute('ROLLBACK;', { readOnly: false, allowDestructive: false, skipPersist: true });
    if (!rb.ok) {
      session.status = 'error';
      return { ok: false, error: rb.error ?? 'Rollback failed.' };
    }
    session.inTransaction = false;
  }
  session.status = 'rolled-back';
  const qTable = quoteSqlIdentifier(session.tableName, params.adapter.capabilities.dialect);
  const verifyRes = await params.adapter.execute(`SELECT * FROM ${qTable} LIMIT 500;`, { readOnly: true, skipPersist: true });
  if (verifyRes.ok) {
    session.latestRows = verifyRes.rows;
  }
  const diff = diffTableRows(session.tableName, session.baselineRows, session.latestRows);
  activeExperiments.delete(params.projectId);
  return { ok: diff.identical, diff, error: diff.identical ? undefined : 'Post-rollback records differed from baseline.' };
}

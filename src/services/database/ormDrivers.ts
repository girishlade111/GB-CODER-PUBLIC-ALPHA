import { DatabaseError, type DatabaseAdapter } from './contracts';
import {
  DRIZZLE_PG_PROXY_URL,
  DRIZZLE_SQL_URL,
  DRIZZLE_SQLITE_PROXY_URL,
  DRIZZLE_VERSION,
  KYSELY_ESM_URL,
  KYSELY_VERSION,
} from './manifest';

/**
 * Real Browser-Local ORM Drivers (MR-11).
 *
 * Strictly zero simulation: every query executes through the live local
 * `DatabaseAdapter` (SQLite WASM, PGlite, or DuckDB-WASM).
 * Heavy ORM packages are lazy-loaded only when explicitly requested.
 */

export async function createDrizzleSqliteProxy(adapter: DatabaseAdapter) {
  if (adapter.id !== 'sqlite-wasm') {
    throw new DatabaseError(
      `drizzle-orm/sqlite-proxy requires sqlite-wasm adapter, got "${adapter.id}".`,
      'DB_UNSUPPORTED_OPERATION',
      { engineId: adapter.id },
    );
  }
  const [proxyMod, sqlMod] = await Promise.all([
    import(/* @vite-ignore */ DRIZZLE_SQLITE_PROXY_URL) as Promise<{
      drizzle: (
        callback: (sql: string, params: unknown[], method: 'run' | 'all' | 'values' | 'get') => Promise<{ rows: unknown }>,
      ) => unknown;
    }>,
    import(/* @vite-ignore */ DRIZZLE_SQL_URL) as Promise<{ sql: unknown }>,
  ]);

  const db = proxyMod.drizzle(async (sql, params, method) => {
    const res = await adapter.execute(sql, { params, allowDestructive: true });
    if (!res.ok) {
      throw new DatabaseError(res.error || 'Drizzle SQLite query failed.', res.errorCode || 'DB_QUERY_FAILED', {
        engineId: adapter.id,
      });
    }
    const tupleRows = res.rows.map((r) => res.columns.map((c) => r[c]));
    if (method === 'get') {
      return { rows: tupleRows[0] ?? [] };
    }
    if (method === 'run') {
      return { rows: [] };
    }
    return { rows: tupleRows };
  });

  return { db, sql: sqlMod.sql, version: DRIZZLE_VERSION, driver: 'sqlite-proxy' as const };
}

export async function createDrizzlePgProxy(adapter: DatabaseAdapter) {
  if (adapter.id !== 'pglite') {
    throw new DatabaseError(
      `drizzle-orm/pg-proxy requires pglite adapter, got "${adapter.id}".`,
      'DB_UNSUPPORTED_OPERATION',
      { engineId: adapter.id },
    );
  }
  const [proxyMod, sqlMod] = await Promise.all([
    import(/* @vite-ignore */ DRIZZLE_PG_PROXY_URL) as Promise<{
      drizzle: (
        callback: (sql: string, params: unknown[], method: 'all' | 'execute') => Promise<{ rows: unknown[] }>,
      ) => unknown;
    }>,
    import(/* @vite-ignore */ DRIZZLE_SQL_URL) as Promise<{ sql: unknown }>,
  ]);

  const db = proxyMod.drizzle(async (sql, params, method) => {
    const res = await adapter.execute(sql, { params, allowDestructive: true });
    if (!res.ok) {
      throw new DatabaseError(res.error || 'Drizzle PostgreSQL query failed.', res.errorCode || 'DB_QUERY_FAILED', {
        engineId: adapter.id,
      });
    }
    if (method === 'execute') {
      return { rows: res.rows };
    }
    return { rows: res.rows.map((r) => res.columns.map((c) => r[c])) };
  });

  return { db, sql: sqlMod.sql, version: DRIZZLE_VERSION, driver: 'pg-proxy' as const };
}

export async function createKyselyLocalInstance(adapter: DatabaseAdapter) {
  const kysely = (await import(/* @vite-ignore */ KYSELY_ESM_URL)) as {
    Kysely: new (config: { dialect: unknown }) => unknown;
    DummyDriver: new () => unknown;
    SqliteAdapter: new () => unknown;
    SqliteIntrospector: new (db: unknown) => unknown;
    SqliteQueryCompiler: new () => unknown;
    PostgresAdapter: new () => unknown;
    PostgresIntrospector: new (db: unknown) => unknown;
    PostgresQueryCompiler: new () => unknown;
    sql: unknown;
  };

  const isPg = adapter.id === 'pglite';

  const makeConnection = () => ({
    async executeQuery(compiledQuery: { sql: string; parameters: readonly unknown[] }) {
      const res = await adapter.execute(compiledQuery.sql, {
        params: [...compiledQuery.parameters],
        allowDestructive: true,
      });
      if (!res.ok) {
        throw new DatabaseError(res.error || 'Kysely query failed.', res.errorCode || 'DB_QUERY_FAILED', {
          engineId: adapter.id,
        });
      }
      return {
        rows: res.rows,
        numAffectedRows: res.rowsAffected !== undefined ? BigInt(res.rowsAffected) : undefined,
      };
    },
    streamQuery() {
      throw new DatabaseError('Streaming queries are unsupported in browser-local Kysely driver.', 'DB_UNSUPPORTED_OPERATION', {
        engineId: adapter.id,
      });
    },
  });

  const driver = {
    async init() {},
    async acquireConnection() {
      return makeConnection();
    },
    async beginTransaction(conn: { executeQuery: (q: { sql: string; parameters: readonly unknown[] }) => Promise<unknown> }) {
      await conn.executeQuery({ sql: 'BEGIN', parameters: [] });
    },
    async commitTransaction(conn: { executeQuery: (q: { sql: string; parameters: readonly unknown[] }) => Promise<unknown> }) {
      await conn.executeQuery({ sql: 'COMMIT', parameters: [] });
    },
    async rollbackTransaction(conn: { executeQuery: (q: { sql: string; parameters: readonly unknown[] }) => Promise<unknown> }) {
      await conn.executeQuery({ sql: 'ROLLBACK', parameters: [] });
    },
    async releaseConnection() {},
    async destroy() {},
  };

  const dialect = {
    createAdapter: () => (isPg ? new kysely.PostgresAdapter() : new kysely.SqliteAdapter()),
    createDriver: () => driver,
    createIntrospector: (db: unknown) =>
      isPg ? new kysely.PostgresIntrospector(db) : new kysely.SqliteIntrospector(db),
    createQueryCompiler: () => (isPg ? new kysely.PostgresQueryCompiler() : new kysely.SqliteQueryCompiler()),
  };

  const db = new kysely.Kysely({ dialect });
  return {
    db,
    sql: kysely.sql,
    version: KYSELY_VERSION,
    dialect: isPg ? ('postgres' as const) : ('sqlite' as const),
  };
}

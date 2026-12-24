# Local Database Studio Architecture

Primary Issue: `#160` (Advanced Local Database Studio)
Related Issue: `#63` (Database Lab reuse path)

## 1. Engine Comparison Matrix

| Capability | SQLite WASM (`@sqlite.org/sqlite-wasm@3.55.0-build1`) | PGlite (`@electric-sql/pglite@0.6.3`) | DuckDB-WASM (`@duckdb/duckdb-wasm@1.32.0`) |
| --- | --- | --- | --- |
| License | Apache-2.0 AND Blessing | Apache-2.0 AND PostgreSQL | MIT |
| Primary Use Case | Embedded relational apps, prototypes, local fixtures | PostgreSQL dialect dev, JSONB, RETURNING, migrations | Analytical SQL, CSV/Parquet/Arrow exploration |
| SQL Dialect | SQLite | PostgreSQL | DuckDB |
| Binary Asset Size | ~909 KB (`sqlite3.wasm`) | ~9.47 MB (`pglite.wasm`) + ~6.30 MB (`pglite.data`) | ~34.24 MB (`duckdb-eh.wasm`) + ~773 KB worker |
| Integrity Verification | Pinned SHA-256 + byte length (`assetLoader.ts`) | Pinned SHA-256 + byte length (`assetLoader.ts`) | Pinned SHA-256 + byte length (`assetLoader.ts`) |
| Persistence | IndexedDB binary snapshot (`gb-coder-databases-v1`) | Native PGlite IdbFs (`idb://gb-pglite-...`) | In-memory worker with IndexedDB SQL snapshots |
| Transactions | Yes (`BEGIN/COMMIT/ROLLBACK`) | Yes (`tx` wrapper) | Yes (`BEGIN/COMMIT/ROLLBACK`) |
| Foreign Key Metadata | `PRAGMA foreign_key_list` (full targets) | `pg_constraint` join (full targets) | Best-effort `duckdb_constraints()` |
| Inline Row Edit | Yes (requires PK) | Yes (requires PK) | No (analytical engine) |
| Schema Ops (Table Builder) | CREATE, ADD COLUMN, RENAME COLUMN (no in-place ALTER COLUMN TYPE) | CREATE, ADD COLUMN, RENAME COLUMN | CREATE, ADD COLUMN, RENAME COLUMN |
| Export Formats | SQL dump, binary `.sqlite`, CSV, JSON, encrypted `.gbdbenc.json` | SQL dump, CSV, JSON, encrypted `.gbdbenc.json` | SQL dump, Parquet (API), CSV, JSON, encrypted `.gbdbenc.json` |
| Import Formats | SQL, binary `.sqlite`, CSV, JSON, encrypted `.gbdbenc.json` | SQL, CSV, JSON, encrypted `.gbdbenc.json` | SQL, Parquet, CSV, JSON, encrypted `.gbdbenc.json` |
| ORM Drivers (Lazy) | `drizzle-orm/sqlite-proxy`, `kysely` | `drizzle-orm/pg-proxy`, `kysely` | SQL execution only |

## 2. Offline Cold-Start & Asset Loading

- All engines load dynamically on demand only when a user creates, opens, or explicitly prepares an engine for offline use.
- Zero WASM engines are downloaded at application startup or forced into the initial PWA precache.
- All three adapters route binary downloads through `fetchVerifiedBinaryAsset` (`src/services/database/assetLoader.ts`) backed by `RUNTIME_ASSET_CACHE_NAME` (`gb-coder-runtime-assets-v1`), enforcing pinned SHA-256 digest and byte-length checks.
- **Cold-start limitation:** ESM loader modules are fetched from the pinned CDN unless cached by the browser HTTP cache or service worker. `checkEngineOfflineReadiness` reports binary cache readiness honestly and never claims full offline support when assets are missing.

## 3. Project Isolation & Data Safety

- Every database record, binary payload, snapshot, migration record, and query history entry is scoped by `projectId` in IndexedDB (`gb-coder-databases-v1`).
- `DatabaseManager` enforces a monotonic `sessionGen` counter incremented on `attachProject`, `openDatabase`, `closeActive`, and active deletion. Delayed query results or schema refreshes from an earlier session are discarded before updating UI state.
- Monaco SQL Editor models are isolated by URI `file:///__gb_db__/<projectId>/<databaseId>.sql`. Autocomplete providers and error markers are disposed cleanly on switch or unmount.
- Destructive SQL (`DROP`, `TRUNCATE`, unbounded `DELETE`, `ALTER ... DROP`) is blocked unless explicitly confirmed.
- Table Builder `ALTER TABLE` operations automatically create a recovery snapshot before execution and never silently drop or recreate populated tables.

## 4. Encrypted Database Export

- `src/services/database/encryptedExport.ts` reuses Phase 02 `src/services/backup/backupCrypto.ts` (`PBKDF2-SHA256`, `AES-256-GCM`, 210,000 iterations).
- Exports produce a versioned JSON envelope (`gb-coder-db-export-encrypted`, v1) containing plaintext byte length and SHA-256 digest verified after decryption.
- Legacy unencrypted exports remain supported.
- Passphrases are never persisted, cached, or logged. Maximum export/import size is bounded at 32 MB (`MAX_IMPORT_FILE_BYTES`).

## 5. Browser & Security Limitations

- Local browser databases are **not** production database servers. They lack TCP sockets, multi-client connection pooling, native C extensions, server-side RBAC, logical replication, and cross-device durability without explicit export/backup.
- Browser storage quotas (IndexedDB/CacheStorage) vary by browser and private-browsing mode.
- Read-only enforcement in adapters checks statement classification (`SELECT`/`PRAGMA`/`EXPLAIN`/`WITH`) as a client-side safety guard; it is not a replacement for server-side database privileges.

## 6. Reusing Database Studio for Issue #63 (Database Lab)

Issue `#63` should reuse this exact engine stack rather than introducing a duplicate database manager or query editor:
- Reuse `DatabaseManager`, `defaultDatabasePersistenceStore`, and the three pinned adapters (`sqliteAdapter`, `pgliteAdapter`, `duckdbAdapter`).
- Reuse `DatabaseSqlEditor`, `DatabaseErDiagram`, `DatabaseTableBuilderModal`, and `erDiagram.ts` / `tableBuilder.ts` helpers.
- Reuse `encryptedExport.ts` and `offlineReadiness.ts` directly.
- Expose lab presets or guided exercises as project templates loaded into `DatabaseManager.createDatabase({ projectId, engineId, initialSql })`.

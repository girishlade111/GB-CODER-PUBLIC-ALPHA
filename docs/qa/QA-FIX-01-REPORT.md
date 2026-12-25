# QA-FIX-01 — Database Security & Project Isolation Report

**Date:** 2026-12-25  
**Target Bugs:** `GB-QA-002` (P1 HIGH), `GB-QA-003` (P1 HIGH)  
**Related Issues:** `#160` (Local Database Studio), `#167` (Multi-Project Workspace)

---

## 1. Executive Summary
- **Overall Status:** **COMPLETE**
- **Summary of Changes:**
  - Hardened DuckDB Parquet import (`GB-QA-002`) to eliminate user-controlled filename SQL interpolation, validate/isolate virtual file names, remove unconditional `allowDestructive: true`, block silent table overwrites, stage replacements safely so failed imports never destroy existing tables, and clean up virtual files in `finally`.
  - Centralized cross-project ownership enforcement (`GB-QA-003`) in `DatabaseManager` via `assertAuthorizedProjectScope()` and `assertProjectOwnership()`, enforced before side effects across `createDatabase` (when attached to another project), `openDatabase`, `renameDatabase`, `duplicateDatabase`, `deleteDatabase`, `runMigrations`, `createSnapshot`, `restoreSnapshot`, `deleteSnapshot`, and `importFileData`, with `sessionGen` async project-switch guards.
  - Updated `DatabasePanel.tsx` to check `res.ok` on `.parquet`, `.csv`, and `.sql` imports so blocked/failed imports display accurate error feedback instead of `"Imported ..."`.
- **Remaining Open Database Finding:** `GB-QA-010` (P3 LOW — `PRAGMA name(val)` read-only syntactic guard bypass) remains intentionally OPEN and pending separate authorization; Local Database Studio remains `PARTIALLY WORKING`.

## 2. Repository Baseline
- **Branch:** `main`
- **Starting Commit:** `67e8c027` (`docs: add comprehensive QA audit reports, bug register, and test matrices`, built on baseline `5924ac65`)
- **Existing Changes Preserved:** All QA audit reports and evidence under `docs/qa/` preserved intact.
- **No commits, pushes, merges, or issue closures performed.**

## 3. Bug Reproduction Results (Before Fix)
Reproduced via isolated scratch script (`repro-qa-fix-01.mjs`) against unmodified `DatabaseManager`:
- **`GB-QA-002` before-fix behavior:**
  - Input filename: `"x'); DROP TABLE sentinel; --.parquet"`
  - `registeredFiles`: `["x'); DROP TABLE sentinel; --.parquet"]`
  - `executedCalls`: `[{"sql":"CREATE OR REPLACE TABLE \"items\" AS SELECT * FROM read_parquet('x'); DROP TABLE sentinel; --.parquet');","allowDestructive":true}]`
- **`GB-QA-003` before-fix behavior (Project A attached, targeting Project B DB/snapshot):**
  - `renameDatabase(dbB.id, 'PWNED_NAME')` -> **SUCCEEDED** (mutated Project B metadata)
  - `duplicateDatabase(dbB.id, 'STOLEN_COPY')` -> **SUCCEEDED** (created copy inside Project B)
  - `restoreSnapshot('snap-B', { confirmed: true })` -> **SUCCEEDED** (cross-project restore allowed)
  - `deleteDatabase(dbB.id, { confirmed: true })` -> **SUCCEEDED** (deleted Project B database)

## 4. GB-QA-002 Remediation
- **Status:** **`FIXED AND VERIFIED`**
- **Safe Virtual File Registration:** `generateInternalVirtualFileName('parquet')` generates collision-resistant `__gbc_import_<ts>_<seq>_<uuid>.parquet` names; user-controlled `options.filename` is rejected on ASCII control chars / null bytes (`DB_POLICY_BLOCKED`) and otherwise never passed to `registerFile()` or SQL.
- **Adapter Hardening:** `DuckDbWasmAdapter.registerFile()` rejects empty names, control chars (via `hasControlChars` loop, ESLint `no-control-regex` clean), `\`, `'`, `"`, `;`, backticks, `..`, `//`, and non-allowlisted characters. Added optional `dropFile(name)` on `DatabaseAdapter` and `DuckDbWasmAdapter`.
- **SQL Construction:** Table name validated via `quoteSqlIdentifier(rawTableName, dialect)`; internal virtual filename escaped via `escapeSqlLiteral(virtualName)`.
- **Replacement Authorization & Failure Safety:**
  - Normal import checks `inspectSchema()` and returns `DB_DESTRUCTIVE_BLOCKED` if table already exists (`allowDestructive: false` for `CREATE TABLE`).
  - Explicit `replace: true` stages into a unique `__gbc_stage_*` table with `allowDestructive: false` first; only after staging succeeds and `sessionGen` is revalidated does it run `adapter.transaction` to drop & rename atomically. Failed staging leaves existing table 100% untouched.
  - `finally` calls `adapter.dropFile(virtualName)` on success, failure, and cancellation.
- **UI Error Honesty:** `DatabasePanel.tsx` now checks `res.ok` for `.parquet`, `.csv`, and `.sql` imports before displaying `"Imported ..."`.

## 5. GB-QA-003 Remediation
- **Status:** **`FIXED AND VERIFIED`**
- **Centralized Helpers (`src/services/database/databaseManager.ts`):**
  - `assertAuthorizedProjectScope(engineId?)` — rejects missing/empty `this.state.projectId` with `DB_POLICY_BLOCKED` (never treats `null` as wildcard).
  - `assertProjectOwnership(ownerProjectId, authorizedProjectId, resourceLabel, engineId?)` — rejects missing or mismatched owner with `DB_POLICY_BLOCKED`.
- **Protected Methods:** `createDatabase` (blocks foreign `projectId` once attached to a project; preserves unattached multi-project seeding when `openAfterCreate: false`), `openDatabase`, `renameDatabase`, `duplicateDatabase`, `deleteDatabase`, `runMigrations`, `createSnapshot`, `restoreSnapshot` (checks destination DB ownership, snapshot ownership, and `snap.engineId === targetEngineId`), `deleteSnapshot`, `importFileData`.
- **Async Race Guards:** Every mutating method captures `sessionGen` and `ownerProjectId` before `await` and revalidates before mutating persistence or patching UI state.

## 6. Security Verification Matrix

| Test ID | Feature / Method | Expected Behavior | Actual Behavior | Status | Evidence |
| --- | --- | --- | --- | :---: | --- |
| `T-PQ-01` | Parquet SQLi filename (`"x'); DROP TABLE sentinel; --.parquet"`) | Sentinel intact, rows imported safely, safe internal name, `allowDestructive: false` | Matched expected on unit + real DuckDB | PASS | `phase09-database-tests.mjs` `H1`, `qa-fix-01-duckdb-browser-verify.mjs` PASS 1 |
| `T-PQ-02` | Parquet null-byte filename | Rejected (`DB_POLICY_BLOCKED`) before registration | Rejected before `registerFile` | PASS | `H1` |
| `T-PQ-03` | Parquet traversal + Unicode filename (`../../बिक्री_2026.parquet`) | Isolated safe name, no collision, rows loaded | Matched expected on unit + real DuckDB | PASS | `H1`, `qa-fix-01-duckdb-browser-verify.mjs` PASS 2 |
| `T-PQ-04` | Unsafe table identifier (`bad"name`) | Double-quote escaped (`"bad""name"`) | Verified escaped | PASS | `H1` |
| `T-PQ-05` | Duplicate table import without `replace` | Blocked (`DB_DESTRUCTIVE_BLOCKED`), existing rows untouched | Blocked on unit + real DuckDB | PASS | `H1`, `qa-fix-01-duckdb-browser-verify.mjs` PASS 3 |
| `T-PQ-06` | Failed replacement (corrupt Parquet, `replace: true`) | Existing table rows 100% intact, virtual file cleaned | Verified intact + `dropFile` called | PASS | `H1`, `qa-fix-01-duckdb-browser-verify.mjs` PASS 4 |
| `T-PQ-07` | Authorized replacement (`replace: true`, valid v2 Parquet) | Atomically swaps rows, sentinel untouched | Exact v2 row loaded, sentinel intact | PASS | `qa-fix-01-duckdb-browser-verify.mjs` PASS 5 |
| `T-PQ-08` | `DuckDbWasmAdapter.registerFile` direct malicious inputs | Quotes, `;`, `\`, `..`, `\0`, empty rejected (`DB_POLICY_BLOCKED`) | All 7 cases rejected | PASS | `H1` |
| `T-OWN-01` | Missing active project scope (`projectId: null`) | `open`/`rename`/`duplicate`/`delete`/`deleteSnapshot` throw `DB_POLICY_BLOCKED` | All 5 threw `DB_POLICY_BLOCKED` | PASS | `I1` |
| `T-OWN-02` | Foreign `createDatabase` while attached to Project A | Throws `DB_POLICY_BLOCKED` | Threw `DB_POLICY_BLOCKED` | PASS | `I1` |
| `T-OWN-03` | Foreign `rename`/`duplicate`/`delete`/`restoreSnapshot`/`deleteSnapshot` | All throw `DB_POLICY_BLOCKED`, Project B untouched, active handle stays open | Verified on unit + real IDB | PASS | `I1`, `qa-fix-01-duckdb-browser-verify.mjs` PASS 6 |
| `T-OWN-04` | Snapshot with missing `projectId` or mismatched `engineId` | Missing owner -> `DB_POLICY_BLOCKED`; engine mismatch -> `DB_UNSUPPORTED_OPERATION` | Matched expected | PASS | `I1` |
| `T-OWN-05` | Invalid/missing IDs | Safe `DB_NOT_OPEN` / `DB_CORRUPT_BACKUP` | Matched expected | PASS | `I1` |
| `T-OWN-06` | Legitimate same-project `rename`/`duplicate`/`snapshot`/`restore`/`delete` | All succeed within Project A | All succeeded | PASS | `I1` |
| `T-OWN-07` | Async project-switch race during `renameDatabase` | Throws `DB_POLICY_BLOCKED`, original metadata intact | Verified intact | PASS | `I1` |

## 7. Real Database Engine Results
- **SQLite WASM (`phase09-carryover-db-verify.mjs`):** PASS (encrypted export, restore, wrong-passphrase/tamper rejection)
- **PGlite (`phase09-carryover-db-verify.mjs`):** PASS (`pg_constraint` FK metadata mapped in ER diagram)
- **DuckDB-WASM (`phase09-carryover-db-verify.mjs` + `qa-fix-01-duckdb-browser-verify.mjs`):** PASS (honest unavailable FK notice + all 6 Parquet/ownership tests)

## 8. Real Browser E2E & Previous-Feature Regression Results
- `scripts/e2e-phase09-database.mjs`: **8/8 PASS** (`EXIT 0`, ran against rebuilt `dist/`)
- `scripts/phase09-database-tests.mjs`: **9/9 PASS** (`EXIT 0`)
- `scripts/mr11-database-tests.mjs`: **9/9 PASS** (`EXIT 0`)
- `scripts/phase07-multi-project-tests.mjs`: PASS (`EXIT 0`)
- `scripts/phase07c-advanced-tests.mjs`: PASS (`EXIT 0`)
- `scripts/workspace-reliability-tests.mjs`: **25/25 PASS** (`EXIT 0`)
- `scripts/backup-restore-tests.mjs`: **40/40 PASS** (`EXIT 0`)
- `scripts/phase11a-storage-offline-tests.mjs`: **15/15 PASS** (`EXIT 0`)

## 9. Build & Quality Check Results (Final Source)

| Command | Exit | Result |
| --- | :---: | --- |
| `npx eslint src/services/database/databaseManager.ts src/services/database/adapters/duckdbAdapter.ts src/services/database/contracts.ts src/components/workbench/DatabasePanel.tsx` | `0` | PASS (0 errors, 0 warnings) |
| `npm run lint` | `0` | PASS (`0 errors, 132 warnings`) |
| `npm run typecheck` | `0` | PASS (0 errors) |
| `NODE_ENV=production npm run build` | `0` | PASS (`101,476 ms`) |
| `npm run verify:bundle` | `0` | PASS (`565.5 kB` JS / `170.8 kB` gzip; `185.5 kB` CSS) |
| `npm run audit:build-output` | `0` | PASS (`15/15`) |
| `git diff --check` | `0` | PASS |
| `node scripts/qa-fix-01-duckdb-browser-verify.mjs` | `0` | PASS (`6/6`) |
| `node scripts/phase09-carryover-db-verify.mjs` | `0` | PASS (`3/3`) |
| `node scripts/e2e-phase09-database.mjs` | `0` | PASS (`8/8`) |

## 10. Files Created & Modified
- **Modified:**
  - `src/services/database/contracts.ts`
  - `src/services/database/adapters/duckdbAdapter.ts`
  - `src/services/database/databaseManager.ts`
  - `src/components/workbench/DatabasePanel.tsx`
  - `scripts/phase09-database-tests.mjs`
  - `docs/qa/BUG-REGISTER.md` (follow-up remediation section appended)
- **Created:**
  - `scripts/qa-fix-01-duckdb-browser-verify.mjs`
  - `docs/qa/QA-FIX-01-REPORT.md`

## 11. Updated Bug Register Summary
- **Target Bugs Fixed & Verified:** `GB-QA-002` (P1), `GB-QA-003` (P1)
- **Remaining P1 Bugs (1):** `GB-QA-001` (Phase 11A false-positive Monaco offline readiness)
- **Remaining P2 Bugs (6):** `GB-QA-004`–`GB-QA-009`
- **Remaining P3 Bugs (5):** `GB-QA-010`–`GB-QA-014` (incl. `GB-QA-010` `PRAGMA name(val)` guard bypass)
- **Newly Discovered Defects:** None

## 12. Remaining Limitations
- `DatabasePanel.tsx` UI does not yet expose a separate replace-confirmation modal for duplicate Parquet table collisions; collisions now fail safely with `DB_DESTRUCTIVE_BLOCKED` and preserve existing data.
- `GB-QA-010` (`PRAGMA name(val)` syntactic read-only guard bypass) remains open; Local Database Studio remains `PARTIALLY WORKING`.

## 13. Final Recommendation
**READY FOR QA-FIX-02**

Both target P1 database defects (`GB-QA-002` and `GB-QA-003`) are remediated, verified against real DuckDB-WASM/SQLite/PGlite engines and IndexedDB in Chromium, and pass all lint, typecheck, build, bundle, and regression gates. Do not start `QA-FIX-02` until explicitly authorized.

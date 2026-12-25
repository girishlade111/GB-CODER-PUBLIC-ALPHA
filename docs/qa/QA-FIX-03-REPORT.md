# QA-FIX-03 — Reliability & Defensive Hardening Report

**Date:** 2026-12-25  
**Target Bugs:** `GB-QA-007` (P2 MEDIUM), `GB-QA-010` (P3 LOW), `GB-QA-011` (P3 LOW), `GB-QA-012` (P3 LOW)  
**Scope Note:** No QA-FIX-04, Phase 11B, Phase 12, or unrelated bug fixes (`GB-QA-006`, `008`, `013`, `014`) were started. No commits, pushes, merges, or issue closures were executed by this remediation run (external workspace auto-commits moved `HEAD` from `5c0a8cdd` to `e3dad14d` during execution).

---

## 1. Executive Summary
- **Overall Status:** **COMPLETE** (`4/4` target bugs **`FIXED AND VERIFIED`**)
  - `GB-QA-007` (P2 MEDIUM — Intermittent Monaco `Canceled` `pageerror`): **`FIXED AND VERIFIED`** (`5/5` consecutive `e2e-phase07c-advanced.mjs` passes with `0` `pageerror`s; zero global error suppression)
  - `GB-QA-010` (P3 LOW — Read-only SQL `PRAGMA name(val)` guard bypass): **`FIXED AND VERIFIED`** (conservative allowlist + `EXPLAIN PRAGMA` check; verified on real SQLite WASM leaving `user_version = 0`)
  - `GB-QA-011` (P3 LOW — Backup crypto depth-20 silent return & unwrapped `atob()`): **`FIXED AND VERIFIED`** (JSON reviver at any depth + iterative `MAX_SAFE_JSON_DEPTH = 64` check + `try/catch` wrapping `atob()` in `BackupDecryptionError`)
  - `GB-QA-012` (P3 LOW — Preview audit bridge missing `ev.source === window.parent`): **`FIXED AND VERIFIED`** (strict source + `window.parent !== window` + type validation; verified in real sandboxed iframe against nested-child & self spoofs)
- **Partially Fixed (unchanged):** `GB-QA-006` (AI Operations History — honest unavailable notice retained).
- **Remaining Open Bugs:** `GB-QA-008` (P2, QA-FIX-06), `GB-QA-013` (P3, QA-FIX-05), `GB-QA-014` (P3, QA-FIX-04/05/06).

---

## 2. Repository Baseline
- **Branch:** `main`
- **Starting Commit:** `5c0a8cdd` (`docs: add QA audit bug register and fix report documents`, following `52fd9ade`)
- **Latest Observed Commit:** `e3dad14d` (workspace auto-committed externally during session)
- **Preserved Changes:** All prior audit reports, `QA-FIX-01-REPORT.md`, `QA-FIX-02-REPORT.md`, and historical evidence preserved intact. (Carry-forward run of `scripts/qa-fix-02-verify.mjs` re-generated `docs/qa/evidence/qa-fix-02-offline-ide-saved.png` and `docs/qa/evidence/qa-fix-02-p11a-ready-verified.png`.)

---

## 3. Before-Fix Reproduction Results
1. **`GB-QA-007`:**
   - Pre-fix `scripts/e2e-phase07c-advanced.mjs`: `3/4 PASS, 1/4 FAIL` (`EXIT_07C_3=1`: `Unexpected page errors: Canceled`).
   - Post-`App.tsx`-reorder only (before `occurrencesHighlight: 'off'`): `1/5 PASS, 4/5 FAIL` (`Canceled`).
   - Diagnostic stack trace (`diag-07c-canceled.mjs`, `@ phase=switch-alpha-copy`):
     `or.cancel (editor.main.js:9:168805)` -> `TM.dispose (editor.main.js:723:100877)` -> `Jd.dispose (editor.main.js:723:101767)` (`this.ID="editor.contrib.wordHighlighter"`).
   - Verified upstream Monaco `0.52.2` bug in `node_modules/monaco-editor/esm/vs/editor/contrib/wordHighlighter/browser/wordHighlighter.js` lines 184 & 192: `this.runDelayer.trigger(...)` drops the returned `Promise`, so cancelling the 50ms `Delayer` during `onDidChangeModel` / `dispose()` throws an unhandled `Canceled` rejection.
2. **`GB-QA-010` (`repro-qa-fix-03.mjs`):**
   - `PRAGMA journal_mode(WAL)` -> `{"allowed":true}`
   - `PRAGMA user_version(42)` -> `{"allowed":true}`
   - `PRAGMA main.foreign_keys(0)` -> `{"allowed":true}`
   - `PRAGMA unknown_x` -> `{"allowed":true}`
3. **`GB-QA-011`:**
   - `safeJsonParse` with `__proto__` at depth `25` -> `BYPASSED (NO THROW)`.
   - `decryptBytesWithPassphrase` with `salt: 'a'` -> threw unwrapped `InvalidCharacterError | DOMException | The string to be decoded is not correctly encoded.`.
4. **`GB-QA-012`:**
   - `src/services/audit/previewAuditBridge.ts:60` accepted any `MessageEvent` matching channel/version/type without verifying `ev.source === window.parent` or `window.parent !== window`, and replied to `ev.source` instead of `window.parent`.

---

## 4. GB-QA-007 — Monaco Cancellation Reliability
- **Root Cause (Verified):** Two contributing lifecycle defects:
  1. Upstream `monaco-editor@0.52.2` `WordHighlighter` (`wordHighlighter.js:184,192`) drops the `Promise` returned by `this.runDelayer.trigger(...)` (50ms debounce), emitting unhandled `Canceled` rejections on rapid model switches (`switch-alpha-copy`) and teardown.
  2. `disposeProjectMonacoModels()` disposed models without detaching active editors first, and `App.tsx` close handlers disposed models *before* `await loadWebContainerService()` and *before* unmounting `<VSCodeMode>`.
- **Implemented Fix (zero global `unhandledrejection` suppression, zero private-field monkey-patching):**
  - `src/components/vscode/VSCodeMode.tsx`: Set `occurrencesHighlight: 'off' as const` in `monacoOptions` with documented note to re-enable after upgrading past `monaco-editor@0.52.2`.
  - `src/utils/monacoModelUri.ts`: Added `detachProjectMonacoEditors()` and updated `disposeProjectMonacoModels()` to detach active editors (`editor.setModel(null)`) before disposing models belonging to `projectId`.
  - `src/App.tsx`: Updated `finalizeCloseProjectTab`, `handleCloseAllSaveAndClose`, and `handleCloseAllDiscardAndClose` to detach editors first, `await loadWebContainerService()`, unmount/switch React state, and defer model disposal via `window.setTimeout(..., 0)` (re-checking `!openProjectIdsRef.current.includes(id)` so immediate reopen never loses fresh models).
- **Dirty-Buffer Protection:** Unchanged; Save All & Close persisted `ALPHA DIRTY` across all 5 runs; Cancel kept tabs open.
- **Five Consecutive Real-Browser Runs (`scripts/e2e-phase07c-advanced.mjs`):**
  - Run 1/5: **PASS** (`EXIT 0`, `0` pageerrors)
  - Run 2/5: **PASS** (`EXIT 0`, `0` pageerrors)
  - Run 3/5: **PASS** (`EXIT 0`, `0` pageerrors)
  - Run 4/5: **PASS** (`EXIT 0`, `0` pageerrors)
  - Run 5/5: **PASS** (`EXIT 0`, `0` pageerrors)
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 5. GB-QA-010 — Read-Only SQL PRAGMA Guard
- **Root Cause:** `validateReadOnlySql()` checked only `stmt.includes('=')`, permitting SQLite parenthesized setter PRAGMAs (`PRAGMA user_version(42)`, `PRAGMA journal_mode(WAL)`), unknown PRAGMAs, and `EXPLAIN PRAGMA ...`.
- **Implemented Policy (`src/services/database/manifest.ts`):**
  - Added `validateReadOnlySqlitePragma()` with two conservative allowlists:
    - `READ_ONLY_SQLITE_INFO_PRAGMAS`: `table_info`, `table_xinfo`, `index_list`, `index_info`, `index_xinfo`, `foreign_key_list`, `foreign_key_check`, `integrity_check`, `quick_check` (optional `schema.` prefix; at most one sanitized identifier/string/integer argument; no `=` or `,`).
    - `READ_ONLY_SQLITE_GETTER_PRAGMAS`: `database_list`, `collation_list`, `compile_options`, `function_list`, `module_list`, `pragma_list`, `encoding`, `foreign_keys`, `journal_mode`, `page_size`, `page_count`, `freelist_count`, `schema_version`, `user_version`, `data_version`, `application_id`, `busy_timeout`, `cache_size`, `synchronous`, `temp_store`, `locking_mode`, `auto_vacuum`, `recursive_triggers`, `secure_delete`, `wal_autocheckpoint`, `query_only`, `read_uncommitted`, `defer_foreign_keys`, `ignore_check_constraints`, `legacy_alter_table`, `reverse_unordered_selects` (strictly NO `=` and NO `(...)` arguments).
  - Unknown, quoted-name (`"user_version"(42)`), comment-evaded, or malformed PRAGMAs fail safely.
  - Also validates `EXPLAIN [QUERY PLAN|ANALYZE] PRAGMA ...`.
  - Confirmed all 3 adapters (`sqliteAdapter.ts:285`, `pgliteAdapter.ts:235`, `duckdbAdapter.ts:327`) enforce `validateReadOnlySql()` at execution boundary when `options.readOnly` is true.
- **Unit & Real SQLite WASM Verification:**
  - `scripts/qa-fix-03-verify.mjs`: Blocked `14/14` mutating/unknown/EXPLAIN/multi-statement PRAGMAs; allowed `11/11` read-only forms.
  - Real SQLite WASM browser run (`verify-sqlite-pragma-real.mjs`): `PRAGMA user_version(42)`, `PRAGMA journal_mode(MEMORY)`, `PRAGMA user_version = 99`, `PRAGMA optimize` all blocked in read-only mode; `PRAGMA user_version` remained `0`; `PRAGMA table_info("notes")` returned 2 columns; `SELECT body FROM notes` returned `'hello'`; writable mode `PRAGMA user_version = 7` succeeded and read back `7`.
- **Remaining Issue #63 Scope:** Client-side syntactic guard only; strict engine-level read-only connection enforcement across all SQL dialects remains tracked under `#63`.
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 6. GB-QA-011 — Backup Crypto Hardening
- **Root Cause:** `assertNoPrototypePollution()` silently stopped recursing at `depth > 20`; `base64ToBytes()` called `atob()` without `try/catch`.
- **Implemented Changes (`src/services/backup/backupCrypto.ts`):**
  - Wrapped `atob(encoded)` in `try/catch`, throwing `BackupDecryptionError('Encrypted backup contains malformed base64 data.')`.
  - Exported `MAX_SAFE_JSON_DEPTH = 64`.
  - Added `JSON.parse` reviver rejecting `__proto__`, `constructor`, and `prototype` at **any** depth.
  - Replaced recursive walk with iterative stack-based `assertNoPrototypePollution()` using `Object.getOwnPropertyNames()` and throwing explicitly when `depth > MAX_SAFE_JSON_DEPTH`.
- **Verification:**
  - `scripts/qa-fix-03-verify.mjs`: Rejected `__proto__`, `constructor`, `prototype` at depths `1`, `25`, and `60`; accepted valid depth `10`; rejected depth `70`; threw structured `BackupDecryptionError` (no `DOMException` / `InvalidCharacterError`) for `'a'`, `'a==='`, `'!!!'`, `''`; real AES-256-GCM round-trip passed; wrong passphrase rejected.
  - `scripts/backup-restore-tests.mjs`: `40/40 PASS`.
  - `scripts/phase02-offline-safety-tests.mjs`: `10/10 PASS`.
  - `scripts/e2e-phase02-offline.mjs`: `6/6 PASS`.
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 7. GB-QA-012 — Preview Audit Bridge Validation
- **Root Cause:** `PREVIEW_AUDIT_PROBE_SCRIPT` lacked `ev.source === window.parent` and `window.parent !== window` validation and replied to `ev.source`.
- **Implemented Changes (`src/services/audit/previewAuditBridge.ts`):**
  - Guarded message handler with `if (!ev || !window.parent || window.parent === window || ev.source !== window.parent) return;`.
  - Hardened type checks: `typeof d === 'object'`, `typeof d.projectId === 'string' && d.projectId`, `typeof d.runId === 'string' && d.runId`.
  - Restricted both success and error `postMessage` replies strictly to `window.parent.postMessage(..., '*')`.
- **Real Browser & Sandbox Verification (`scripts/qa-fix-03-verify.mjs`):**
  - Inside `sandbox="allow-scripts"` iframe (no `allow-same-origin`): self-sent spoof (`window.postMessage`) and nested child iframe spoof (`parent.postMessage`) produced `0` replies; malformed string, empty `projectId`, and wrong `type` produced `0` replies; authorized parent `audit-request` returned `1` `audit-result` (`runId: 'LEGIT_PARENT'`, `projectId: 'p1'`) with `rendered-duplicate-id` finding.
  - `scripts/e2e-phase08-audit.mjs`: `4/4 PASS`.
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 8. Security Verification Matrix

| Test ID | Expected Behavior | Actual Behavior | Status | Evidence |
| --- | --- | --- | :---: | --- |
| `S-03-01` | Block 14 mutating/unknown/EXPLAIN/multi-statement SQLite PRAGMAs | All 14 blocked | PASS | `qa-fix-03-verify.mjs` |
| `S-03-02` | Allow 11 verified read-only SQLite PRAGMAs & SELECT | All 11 allowed | PASS | `qa-fix-03-verify.mjs` |
| `S-03-03` | Real SQLite WASM preserves `user_version=0` after rejected PRAGMAs | Preserved `0`; writable mode set `7` | PASS | `verify-sqlite-pragma-real.mjs` |
| `S-03-04` | Reject `__proto__`/`constructor`/`prototype` at depths 1, 25, 60 | All 9 rejected | PASS | `qa-fix-03-verify.mjs` |
| `S-03-05` | Reject nesting depth `70` (`> 64`), accept depth `10` | Matched expected | PASS | `qa-fix-03-verify.mjs` |
| `S-03-06` | Bad Base64 throws `BackupDecryptionError` (no `DOMException`) | All 4 malformed inputs threw `BackupDecryptionError` | PASS | `qa-fix-03-verify.mjs` |
| `S-03-07` | Real AES-256-GCM round-trip + wrong passphrase rejection | Exact match + `BackupDecryptionError` | PASS | `qa-fix-03-verify.mjs` |
| `S-03-08` | Audit probe rejects nested child iframe, self, malformed, empty `projectId`, wrong `type` | `0` spoof replies; `1` legit parent reply with duplicate-ID finding | PASS | `qa-fix-03-verify.mjs` |
| `S-03-09` | `disposeProjectMonacoModels` detaches active editor before disposing target project only | `['setModel:null', 'dispose:A']` | PASS | `qa-fix-03-verify.mjs` |

---

## 9. Automated Test Results

| Command / Script | Exit | Result |
| --- | :---: | --- |
| `node scripts/qa-fix-03-verify.mjs` | `0` | **PASS (4/4 groups)** |
| `node scripts/phase07-multi-project-tests.mjs` | `0` | **PASS (17/17)** |
| `node scripts/phase07b-stabilization-tests.mjs` | `0` | **PASS (8/8)** |
| `node scripts/phase07c-advanced-tests.mjs` | `0` | **PASS (5/5)** |
| `node scripts/phase08-audit-tests.mjs` | `0` | **PASS (5/5)** |
| `node scripts/phase09-database-tests.mjs` | `0` | **PASS (9/9)** |
| `node scripts/mr11-database-tests.mjs` | `0` | **PASS (9/9)** |
| `node scripts/phase02-offline-safety-tests.mjs` | `0` | **PASS (10/10)** |
| `node scripts/backup-restore-tests.mjs` | `0` | **PASS (40/40)** |
| `node scripts/phase03-checkpoint-tests.mjs` | `0` | **PASS (8/8)** |
| `node scripts/phase11a-storage-offline-tests.mjs` | `0` | **PASS (15/15)** |
| `node scripts/editor-persistence-tests.mjs` | `0` | **PASS (40/40)** |
| `node scripts/workspace-reliability-tests.mjs` | `0` | **PASS (25/25)** |
| `node scripts/workspace-coordination-tests.mjs` | `0` | **PASS (13/13)** |

---

## 10. Real Browser E2E & Previous Remediation Results

| Command / Script | Exit | Result |
| --- | :---: | --- |
| `node scripts/e2e-phase07c-advanced.mjs` (Run 1–5 consecutive) | `0` × 5 | **5/5 PASS (`0` `Canceled` `pageerror`s)** |
| `node scripts/e2e-phase07-multi-project.mjs` | `0` | **PASS (`0` pageerrors)** |
| `node scripts/e2e-phase07b-stabilization.mjs` | `0` | **PASS (4/4)** |
| `node scripts/e2e-phase08-audit.mjs` | `0` | **PASS (4/4)** |
| `node scripts/e2e-phase09-database.mjs` | `0` | **PASS (8/8)** |
| `node scripts/phase09-carryover-db-verify.mjs` | `0` | **PASS (3/3)** |
| `node scripts/qa-fix-01-duckdb-browser-verify.mjs` | `0` | **PASS (6/6)** |
| `node scripts/e2e-phase02-offline.mjs` | `0` | **PASS (6/6)** |
| `node scripts/qa-fix-02-verify.mjs` | `0` | **PASS (6/6)** |
| `verify-sqlite-pragma-real.mjs` (scratch real SQLite WASM) | `0` | **PASS** |
| `node scripts/e2e-phase11a-storage-offline.mjs` | `1` | **FAIL (6/7, pre-existing flake `time-machine-modal` at line 358, tracked in `GB-QA-014`)** |

---

## 11. Build & Quality Gate Results

| Command | Exit | Result |
| --- | :---: | --- |
| `npm run typecheck` | `0` | PASS (`0` errors) |
| `npx eslint src/utils/monacoModelUri.ts src/App.tsx src/services/database/manifest.ts src/services/backup/backupCrypto.ts src/services/audit/previewAuditBridge.ts` | `0` | PASS (`0` errors, `0` warnings) |
| `npx eslint src/components/vscode/VSCodeMode.tsx` | `0` | PASS (`0` errors, `7` pre-existing warnings) |
| `npm run lint` | `0` | PASS (`0` errors, `132` warnings — exact baseline) |
| `npm run verify:deploy` | `0` | PASS (`--live-url` skipped locally) |
| `NODE_ENV=production npm run build` | `0` | PASS (`66,019 ms`) |
| `npm run verify:bundle` | `0` | PASS (`566.5 kB` JS / `171.0 kB` gzip; `185.5 kB` CSS; vs QA-FIX-02 `565.6 kB` / `170.8 kB` gzip / `185.5 kB` CSS) |
| `npm run audit:build-output` | `0` | PASS (`15/15`) |

---

## 12. Files Created and Modified (`5c0a8cdd..HEAD` + Docs)
- `src/utils/monacoModelUri.ts`
- `src/App.tsx`
- `src/components/vscode/VSCodeMode.tsx`
- `src/services/database/manifest.ts`
- `src/services/backup/backupCrypto.ts`
- `src/services/audit/previewAuditBridge.ts`
- `scripts/qa-fix-03-verify.mjs`
- `docs/qa/QA-FIX-03-REPORT.md` (this file)
- `docs/qa/BUG-REGISTER.md` (appended QA-FIX-03 remediation section)
- `docs/qa/evidence/qa-fix-02-offline-ide-saved.png`, `docs/qa/evidence/qa-fix-02-p11a-ready-verified.png` (refreshed by running `scripts/qa-fix-02-verify.mjs`)

---

## 13. Updated Bug Register Summary
- **Fixed & Verified (`10` total):** `GB-QA-001`, `GB-QA-002`, `GB-QA-003`, `GB-QA-004`, `GB-QA-005`, `GB-QA-007`, `GB-QA-009`, `GB-QA-010`, `GB-QA-011`, `GB-QA-012`
- **Partially Fixed (`1`):** `GB-QA-006` (AI Operations History — honest unavailable notice retained)
- **Open P1 Bugs:** `0`
- **Open P2 Bugs (`1`):** `GB-QA-008` (COEP test infrastructure false-pass — QA-FIX-06)
- **Open P3 Bugs (`2`):** `GB-QA-013` (mobile clipping — QA-FIX-05), `GB-QA-014` (accessibility, bundle, lint warnings, flaky `time-machine-modal` — QA-FIX-04/05/06)
- **Newly Discovered Unfixed Defects:** `0`

---

## 14. Remaining Limitations
- Word-occurrence highlighting (`occurrencesHighlight`) is disabled in `VSCodeMode` as a clean workaround for upstream `monaco-editor@0.52.2` `wordHighlighter.js` unhandled `Delayer.cancel()` rejections; re-enable once Monaco is upgraded past `0.52.2`.
- Issue `#63` strict engine-level read-only enforcement across all SQL dialects remains outside `GB-QA-010`'s client-side syntactic guard scope.
- `scripts/e2e-phase11a-storage-offline.mjs` step 7 (`time-machine-modal`) remains flaky (`GB-QA-014`).
- External workspace auto-commits moved `HEAD` from `5c0a8cdd` to `e3dad14d` during execution.

---

## 15. Final Recommendation
**`READY FOR QA-FIX-04`**

All four QA-FIX-03 target bugs (`GB-QA-007`, `GB-QA-010`, `GB-QA-011`, `GB-QA-012`) are `FIXED AND VERIFIED`, including `5/5` consecutive `e2e-phase07c-advanced.mjs` runs with `0` `pageerror`s, real SQLite WASM state preservation, real AES-256-GCM round-trip & negative tests, and real sandboxed iframe message-source validation. All 14 unit suites (`204/204` + `qa-fix-03-verify.mjs`) and carry-forward E2E suites passed with zero new regressions.

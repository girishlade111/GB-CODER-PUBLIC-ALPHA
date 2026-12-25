# GB Coder — Fix Priority Roadmap

Sequential remediation plan derived strictly from confirmed findings in [BUG-REGISTER.md](BUG-REGISTER.md). Do not start Phase 11B or Phase 12 until `QA-FIX-01` and `QA-FIX-02` pass regression gates.

---

## QA-FIX-01: Critical Security & Data-Isolation Defects
- **Related Bug IDs:** `GB-QA-002`, `GB-QA-003`
- **Objective:** Close DuckDB Parquet SQL injection and enforce cross-project ownership in all `DatabaseManager` mutating methods.
- **Dependencies:** None
- **Affected Files:** `src/services/database/databaseManager.ts`, `src/services/database/adapters/duckdbAdapter.ts`
- **Required Changes:**
  - Validate/sanitize DuckDB virtual filename (or generate an internal safe identifier) and escape SQL literals; avoid `allowDestructive: true` without explicit `replace`.
  - Add `assertProjectOwnership()` to `renameDatabase`, `duplicateDatabase`, `deleteDatabase`, and `restoreSnapshot`.
- **Required Regression Tests:** Extend `scripts/phase09-database-tests.mjs` with malicious Parquet filename and cross-project mutation rejection tests.
- **Acceptance Criteria:** Zero SQL injection execution; cross-project DB/snapshot calls throw `DB_POLICY_BLOCKED`.
- **Estimated Complexity:** LOW

## QA-FIX-02: Offline Readiness Integrity & Core Functional Defects
- **Related Bug IDs:** `GB-QA-001`, `GB-QA-004`, `GB-QA-005`, `GB-QA-006`, `GB-QA-009`
- **Objective:** Fix broken Phase 11A offline Monaco preparation, harden `PreviewSharePage`, fix `?fork=` route, wire/label `CodeHistoryPage` AI Operations tab, and add secret scanning to CodePen/JSFiddle exports.
- **Dependencies:** None
- **Affected Files:** `src/services/offline/offlineReadinessService.ts`, `src/components/PreviewSharePage.tsx`, `src/App.tsx`, `src/services/shareLinkService.ts`
- **Required Changes:**
  - Warm `import('monaco-editor')` + `import('@monaco-editor/react')` + required IDE/worker chunks; switch `hasMonacoChunk` from OR to AND verification.
  - Escape `<`, `>`, `\u2028`, `\u2029` when embedding JSON inside `<script>` in `PreviewSharePage.tsx`; change `?fork=` URL to `/app/?fork=`.
  - Wire persisted AI selection history into `CodeHistoryPage` or hide/label the tab accurately.
  - Invoke `detectPotentialSecrets()` inside `prepareExternalExport()`.
- **Required Regression Tests:** Fresh SW-controlled warm-offline Playwright E2E that opens IDE offline after preparing Editor chunks and asserts Monaco mounts/edits/saves; unit tests for `</script>` escaping and secret blocking on CodePen/JSFiddle.
- **Acceptance Criteria:** No false-positive `Edit: READY` offline state; offline IDE opens cleanly after explicit preparation; `</script>` payload cannot break out of inline script.
- **Estimated Complexity:** MEDIUM

## QA-FIX-03: Reliability, Hardening & Defensive Edge Cases
- **Related Bug IDs:** `GB-QA-007`, `GB-QA-010`, `GB-QA-011`, `GB-QA-012`
- **Objective:** Eliminate intermittent `Canceled` `pageerror` on Close All Projects and close remaining low-severity defensive gaps.
- **Dependencies:** None
- **Affected Files:** `src/App.tsx`, `src/components/vscode/VSCodeMode.tsx`, `src/services/database/manifest.ts`, `src/services/backup/backupCrypto.ts`, `src/services/audit/previewAuditBridge.ts`
- **Required Changes:** Catch Monaco `Canceled` rejections on model disposal; block `PRAGMA name(val)` in read-only SQL check; use `JSON.parse` reviver and wrap `atob` errors in `backupCrypto.ts`; check `ev.source === window.parent` in `previewAuditBridge.ts`.
- **Required Regression Tests:** Repeated Close All Projects E2E loop (5x, 0 pageerrors); unit tests for `PRAGMA journal_mode(WAL)` rejection, depth-25 `__proto__` JSON rejection, and wrong-source probe message drop.
- **Acceptance Criteria:** 0 unhandled `Canceled` errors across 5 consecutive runs; all hardening tests pass.
- **Estimated Complexity:** LOW–MEDIUM

## QA-FIX-04: Bundle & Code-Splitting Hygiene
- **Related Bug IDs:** `GB-QA-014` (bundle portion)
- **Objective:** Trim `fullstackFeature` chunk and investigate duplicate editor CSS chunks.
- **Dependencies:** None
- **Affected Files:** `src/components/vscode/VSCodeMode.tsx`, `vite.config.ts`
- **Required Changes:** Lazy-load `SnapshotManagerModal` and `FileTimelinePanel` via `React.lazy`; inspect `editor-Ck81uxpO.css` (65.1 KB) vs `editor-BHu7tSW7.css` (62.8 KB).
- **Acceptance Criteria:** `fullstackFeature` reduced measurably; `verify:bundle` continues passing.
- **Estimated Complexity:** LOW

## QA-FIX-05: Mobile UI Clipping & Accessibility
- **Related Bug IDs:** `GB-QA-013`, `GB-QA-014` (a11y portion)
- **Objective:** Fix `390x844` clipping and upgrade legacy modals/selects/tabs to accessible patterns.
- **Dependencies:** None
- **Affected Files:** `src/components/projects/DashboardShell.tsx`, `src/components/workbench/WorkbenchBottomPanel.tsx`, `src/components/history/CodeHistoryPage.tsx`, `src/components/storage/StorageAndOfflineModal.tsx`, `SessionManager.tsx`, `SnippetManager.tsx`, `AiProviderSettingsModal.tsx`, `OutputPanel.tsx`
- **Required Changes:** Fix mobile header & bottom-panel truncation; add `role="dialog"`, `Escape`, `aria-label` to `CodeHistoryPage` modals; add `role="tablist"`/`role="tab"`/`aria-selected` to `StorageAndOfflineModal`; replace remaining 9 native `<select>` elements with `VscSelect`.
- **Acceptance Criteria:** Clean screenshots at `390x844` with zero clipped labels; zero native `<select>` in `src/components/`.
- **Estimated Complexity:** MEDIUM

## QA-FIX-06: Test Suite Reliability & Coverage Fixes
- **Related Bug IDs:** `GB-QA-008`, `GB-QA-014` (test portion)
- **Objective:** Eliminate false-pass reporting, outdated route tests, flaky waits, and direct-IDB offline test shortcuts.
- **Dependencies:** `QA-FIX-02`
- **Affected Files:** `scripts/coep-resource-tests.mjs`, `scripts/e2e-phase02-offline.mjs`, `scripts/e2e-phase11a-storage-offline.mjs`, mock IDB helper
- **Required Changes:**
  - Make `coep-resource-tests.mjs` exit non-zero on 0 executed tests or catch errors; probe `/app/` and `/ide` instead of `/`.
  - Stabilize `e2e-phase11a-storage-offline.mjs` Command Palette wait and test real UI edit/save offline instead of direct IDB put.
  - Add `getAll()` to mock IDB store used by `phase1h` and template suites.
- **Acceptance Criteria:** Running `coep-resource-tests.mjs` with no server exits `1`; running against `preview-combined.mjs` passes all applicable checks.
- **Estimated Complexity:** LOW

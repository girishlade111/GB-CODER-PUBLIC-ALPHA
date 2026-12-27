# GB Coder — Bug Register

All confirmed defects from the 2026-12-25 QA Audit. Zero product files were modified during this audit.

| Bug ID | Title | Severity | Feature / Phase | Related Issue | Status |
| --- | --- | :---: | --- | --- | --- |
| `GB-QA-001` | `Prepare for Offline` for Monaco falsely reports `Cached` / `READY` while leaving `editor.main` and workers uncached | **P1 HIGH** | Phase 11A Offline Readiness | #59, #158 | CONFIRMED |
| `GB-QA-002` | SQL injection via unescaped Parquet `options.filename` in `DatabaseManager.importFileData` | **P1 HIGH** | Phase 09 Database Studio | #160 | CONFIRMED |
| `GB-QA-003` | Missing cross-project `projectId` ownership checks in `DatabaseManager` mutating methods | **P1 HIGH** | Phase 09 Database Studio | #160, #167 | CONFIRMED |
| `GB-QA-004` | `PreviewSharePage` embeds unescaped `JSON.stringify(javascript)` inside inline `<script>` in `srcDoc` | **P2 MEDIUM** | Preview Sharing | — | CONFIRMED |
| `GB-QA-005` | `PreviewSharePage` "Fork in GB Coder" link points to `/` instead of `/app/` | **P2 MEDIUM** | Preview Sharing | — | CONFIRMED |
| `GB-QA-006` | `CodeHistoryPage` "AI Operations" tab hardcoded to `selectionHistory={[]}` in `App.tsx` | **P2 MEDIUM** | Phase 01 Code History | #142–#145 | CONFIRMED |
| `GB-QA-007` | Intermittent unhandled `Canceled` `pageerror` after Close All Projects in multi-project IDE | **P2 MEDIUM** | Phase 07C Multi-Project | #167 | CONFIRMED (Flaky 1/2) |
| `GB-QA-008` | `coep-resource-tests.mjs` reports false-pass 0/0 on `ERR_CONNECTION_REFUSED` & tests `/` for COEP | **P2 MEDIUM** | Test Infrastructure / COEP | — | CONFIRMED |
| `GB-QA-009` | `openInCodePen` / `openInJsFiddle` omit `detectPotentialSecrets()` check | **P2 MEDIUM** | Phase 02 External Export | #134 | CONFIRMED |
| `GB-QA-010` | Read-only SQL syntactic guard allows mutating SQLite `PRAGMA name(value)` form | **P3 LOW** | Phase 09/11A DB Guard | #160, #63 | CONFIRMED |
| `GB-QA-011` | `assertNoPrototypePollution` stops recursing at `depth > 20`; `base64ToBytes` leaks `DOMException` | **P3 LOW** | Phase 02 Backup Crypto | #158 | CONFIRMED |
| `GB-QA-012` | `previewAuditBridge` probe does not check `ev.source === window.parent` | **P3 LOW** | Phase 08 Auditor Bridge | #164 | CONFIRMED |
| `GB-QA-013` | Mobile `390x844` clipping on Dashboard top bar and IDE bottom panel | **P3 LOW** | Responsive UI | — | CONFIRMED |
| `GB-QA-014` | A11y gaps (`CodeHistoryPage` modals, `StorageAndOfflineModal` tabs, 9 native `<select>`), eager `VSCodeMode` imports, flaky `e2e-phase11a` selector timing | **P3 LOW** | UI/A11y/Perf/Tests | — | CONFIRMED |

---

## Detailed Defect Entries

### GB-QA-001 — False-Positive Offline Readiness for Monaco Editor (`P1 HIGH`)
- **Affected Feature / Phase:** Phase 11A — Offline Readiness Checker & Prepare for Offline (`#59`, `#158`)
- **Environment:** Production build (`5924ac65`), Chromium `151.0.7922.34`, `preview-combined.mjs`
- **Preconditions:** Fresh browser context; SW registered and controlling `/app/`; Monaco editor not yet opened online.
- **Reproduction Steps:**
  1. Navigate to `/app/`, reload once so SW controls the page.
  2. Open Settings -> Offline Readiness.
  3. Check only `Editor lazy chunks (Monaco)` (`prep-checkbox-lazy-editor-chunks`).
  4. Click `Prepare Selected (1)` (`btn-prepare-offline`).
  5. Observe `Cached` badge and `Preparation completed` notice.
  6. Disconnect network (`setOffline(true)`) and navigate to `/app/projects/<id>/ide`.
- **Expected Behavior:** Either all required chunks (`monaco-react`, `editor.main`, `editor.api`, `fullstackFeature`, Monaco workers) are cached and offline IDE opens Monaco cleanly, OR the checker honestly remains `PARTIAL` and discloses missing chunks.
- **Actual Behavior:** Checker uses OR matching `/(?:editor\.main|monaco-react|editor\.api)[^/?]*\.js/i`, displays `Cached` after warming only `editor.api.js`, and opening `/app/projects/p11a-repro/ide` offline renders the 500 error boundary.
- **Reproducibility:** 100% deterministic (reproduced live).
- **Evidence:** `docs/qa/evidence/qa-p11a-false-ready-edit.png`, `docs/qa/evidence/qa-p11a-offline-ide-broken.png`, `scripts/qa-phase11a-monaco-bug-repro.mjs`.
- **Suspected Files / Root Cause (Verified):** `src/services/offline/offlineReadinessService.ts:314` (OR regex) and `src/services/offline/offlineReadinessService.ts:725` (`import('monaco-editor/esm/vs/editor/editor.api.js')` instead of `import('monaco-editor')` + `@monaco-editor/react` + workers).
- **Recommended Fix:** Warm `import('monaco-editor')` and `import('@monaco-editor/react')` (and document/warm required IDE shell/worker chunks); change line 314 from OR to AND checking every required chunk.
- **Regression Test:** Real-browser Playwright test: fresh SW-controlled context -> Prepare Editor chunks -> go offline -> open `/app/projects/<id>/ide` -> assert `.monaco-editor` mounts, edits, and saves cleanly.

### GB-QA-002 — DuckDB Parquet Filename SQL Injection (`P1 HIGH`)
- **Affected Feature / Phase:** Phase 09 — Local Database Studio (`#160`)
- **Suspected Files / Root Cause (Verified):** `src/services/database/databaseManager.ts:678` interpolates raw `fname` directly into ``CREATE OR REPLACE TABLE "${tname}" AS SELECT * FROM read_parquet('${fname}');`` with `{ allowDestructive: true }`. `src/services/database/adapters/duckdbAdapter.ts:247` only checks `..`, `\0`, and slashes — it does not escape or reject single quotes (`'`).
- **Reproduction:** Pass `filename: "x'); DROP TABLE users; --.parquet"` to `DatabaseManager.importFileData({ kind: 'parquet', ... })` on an open DuckDB database.
- **Impact:** Arbitrary SQL execution inside the active local DuckDB database via crafted filename, bypassing destructive-SQL confirmation because `allowDestructive: true` is set.
- **Recommended Fix:** Strictly sanitize/validate `fname` to safe basename characters (or generate a fixed internal virtual filename like `__import_<timestamp>.parquet`) and escape SQL literals via `escapeSqlLiteral`; never pass `allowDestructive: true` unless `options.replace` is explicitly confirmed.
- **Regression Test:** Unit + DuckDB test asserting malicious filenames containing `'`, `;`, or `--` are rejected or safely parameterized without dropping tables.

### GB-QA-003 — Missing Cross-Project Ownership Checks in `DatabaseManager` (`P1 HIGH`)
- **Affected Feature / Phase:** Phase 09 / Phase 07 — Project Isolation (`#160`, `#167`)
- **Suspected Files / Root Cause (Verified):** `src/services/database/databaseManager.ts` checks `if (this.state.projectId && meta.projectId !== this.state.projectId)` in `openDatabase` (line 208) and `deleteSnapshot` (line 578), but omits it in:
  - `renameDatabase` (lines 293–305)
  - `duplicateDatabase` (lines 307–323)
  - `deleteDatabase` (lines 325–347)
  - `restoreSnapshot` (lines 546–573)
- **Impact:** If called with a foreign `databaseId` or `snapshotId`, Project A session can rename, duplicate, delete, or overwrite with Project B's database artifacts.
- **Recommended Fix:** Add a shared `assertProjectOwnership(ownerProjectId, label)` helper and invoke it in all 4 methods (and return `DB_POLICY_BLOCKED`).
- **Regression Test:** Add cross-project rejection assertions for all 4 methods in `scripts/phase09-database-tests.mjs`.

### GB-QA-004 — `PreviewSharePage` Unescaped `</script>` Inside Inline `<script>` (`P2 MEDIUM`)
- **Affected Feature:** Shared Preview Page (`/preview/:id`)
- **Suspected Files / Root Cause (Verified):** `src/components/PreviewSharePage.tsx:40, 82-83` injects `JSON.stringify(javascript)` directly inside `<script> ... const sanitizedJs = ${compiledJavaScriptString}; eval(sanitizedJs); </script>`. `JSON.stringify` does not escape `</script>` or `\u2028`/`\u2029`.
- **Impact:** A shared preview containing `</script><script>...` breaks out of the inline script block inside `srcDoc`, bypassing the HTML sanitizer on lines 22–29. Parent origin remains isolated because `sandbox="allow-scripts"` omits `allow-same-origin`.
- **Recommended Fix:** Escape `<` as `\u003c` (and `>` as `\u003e`, line separators as `\u2028`/`\u2029`), remove misleading `sanitizedJs` naming, and avoid regex-only HTML sanitization where feasible.

### GB-QA-005 — `PreviewSharePage` Fork Link Targets Marketing Root `/` (`P2 MEDIUM`)
- **Affected Feature:** Shared Preview Fork Flow
- **Suspected Files / Root Cause (Verified):** `src/components/PreviewSharePage.tsx:95` builds `https://code.ladestack.in/?fork=${encodeURIComponent(shortId)}`, while `?fork=` is only read in `src/App.tsx:817` (mounted at `/app/`), and `vercel.json` has no rewrite for `/?fork=` to `/app/`.
- **Recommended Fix:** Change line 95 to `https://code.ladestack.in/app/?fork=${encodeURIComponent(shortId)}`.

### GB-QA-006 — `CodeHistoryPage` AI Operations Tab Hardcoded Empty (`P2 MEDIUM`)
- **Affected Feature / Phase:** Phase 01 — Code History (`#142–#145`)
- **Suspected Files / Root Cause (Verified):** `src/App.tsx:3815` renders `<CodeHistoryPage onLoadCode={handleLoadHistoryCode} selectionHistory={[]} />`.
- **Impact:** The "AI Operations" tab is always empty regardless of user activity.
- **Recommended Fix:** Either pass persisted AI selection history state from `App.tsx` or hide/clearly label the tab as unavailable until wired.

### GB-QA-007 — Intermittent Unhandled `Canceled` `pageerror` After Close All Projects (`P2 MEDIUM`)
- **Affected Feature / Phase:** Phase 07C — Multi-Project Workspace (`#167`)
- **Evidence:** `scripts/e2e-phase07c-advanced.mjs` Run 1 exited `1` with `AssertionError: Unexpected page errors: Canceled` after passing all 5 checks; Run 2 passed (`5/5`, 0 pageerrors).
- **Recommended Fix:** Audit Monaco model disposal and async cancellation hooks invoked during `Close All Projects` so disposed-editor promises catch Monaco's `Canceled` sentinel error cleanly.

### GB-QA-008 — `coep-resource-tests.mjs` False-Pass & Outdated Route Assumptions (`P2 MEDIUM`)
- **Affected Feature:** Automated Test Infrastructure
- **Evidence:**
  - Without server on `:4175`, threw `ERR_CONNECTION_REFUSED`, ran `0/0` tests, printed `"ALL 15 COEP RESOURCE COMPATIBILITY TESTS PASSED SUCCESSFULLY!"`, and exited `0`.
  - With live `preview-combined.mjs --port=4175`, exited `1` (`10/15 PASS, 5/15 FAIL`): Tests 1, 3, 4, 13 checked `/` (marketing root, intentionally without COEP/COOP); Test 7 Unsplash failed/null CORP.
- **Recommended Fix:** Fail non-zero on 0 executed tests or catch blocks; point Tests 1, 3, 4, 13 to `/app/` or `/ide`; use deterministic local/self-hosted or mocked CORP asset check for Test 7.

### GB-QA-009 — External CodePen/JSFiddle Export Omits Secret Scan (`P2 MEDIUM`)
- **Affected Feature / Phase:** Phase 02 — Share & Export (`#134`)
- **Suspected Files / Root Cause (Verified):** `src/services/shareLinkService.ts:239-302` (`prepareExternalExport`, `openInCodePen`, `openInJsFiddle`) posts code directly to third-party endpoints without calling `detectPotentialSecrets()` (unlike `buildShareLink` / `buildShareLinkAsync`).
- **Recommended Fix:** Run `detectPotentialSecrets()` inside `prepareExternalExport()` and block/warn before posting to external domains.

### GB-QA-010 — Read-Only SQL Guard Allows `PRAGMA name(val)` Form (`P3 LOW`)
- **Affected File:** `src/services/database/manifest.ts:232` only checks `stmt.includes('=')`, missing SQLite mutating syntax like `PRAGMA journal_mode(WAL)` or `PRAGMA user_version(42)`.
- **Recommended Fix:** Block `PRAGMA` statements containing `(` or `=`, or allowlist read-only `PRAGMA` info names only.

### GB-QA-011 — `backupCrypto.ts` Depth Limit & `atob` Error Wrapping (`P3 LOW`)
- **Affected File:** `src/services/backup/backupCrypto.ts:51-54, 277`. `assertNoPrototypePollution` silently returns when `depth > 20`; `base64ToBytes` does not wrap `atob()` exceptions in `BackupDecryptionError`.
- **Recommended Fix:** Use a `JSON.parse` reviver that rejects dangerous keys at any depth (or reject nesting > max depth) and wrap `atob` in `try/catch`.

### GB-QA-012 — `previewAuditBridge.ts` Probe Missing `ev.source === window.parent` (`P3 LOW`)
- **Affected File:** `src/services/audit/previewAuditBridge.ts:60`. Any nested iframe could send `audit-request` and receive contrast/duplicate-ID findings.
- **Recommended Fix:** Guard `if (ev.source !== window.parent) return;` at line 61.

### GB-QA-013 — Mobile `390x844` Viewport Clipping (`P3 LOW`)
- **Evidence:**
  - `docs/qa/evidence/qa-dashboard-390-dark.png`: Dashboard header clips `LadeStack / GB` behind `+ New`.
  - `docs/qa/evidence/qa-ide-390-dark.png`: IDE bottom panel clips `OUTPUT` tab label (`OUTPU`) behind `+`, and clips `Start WebContainer` banner text on the right edge.
- **Recommended Fix:** Shorten mobile brand label / hide secondary text below `sm:`, enable horizontal scroll/compact icons for mobile bottom panel tabs, and wrap terminal idle banner text.

### GB-QA-014 — Accessibility, Eager Imports, ESLint Warnings, & Flaky Test Debt (`P3 LOW`)
- **Details:**
  - `CodeHistoryPage.tsx` preview modals lack `Escape` handling, `role="dialog"`, `aria-modal`, and close `aria-label`.
  - `StorageAndOfflineModal.tsx` tabs lack `role="tablist"`, `role="tab"`, `aria-selected`.
  - 9 legacy native `<select>` elements remain (`CodeHistoryPage.tsx:298,316`, `SessionManager.tsx:305,516`, `SnippetManager.tsx:425,437,449`, `AiProviderSettingsModal.tsx:1997`, `OutputPanel.tsx:115`).
  - `VSCodeMode.tsx` eagerly imports `SnapshotManagerModal` (1,202 lines) and `FileTimelinePanel` (405 lines) into `fullstackFeature` (`807.10 kB`).
  - `132` legacy ESLint warnings (`@typescript-eslint/no-explicit-any`).
  - `e2e-phase11a-storage-offline.mjs` flaky `time-machine-modal` timeout (Run 1 fail, Run 2 pass) and direct IDB write in offline step 8 instead of UI edit.
  - `phase1h-security-acceptance-tests.mjs` and template test mock IDB lacks `store.getAll()`.

---

## QA-FIX-01 Remediation Update (2026-12-25)

Historical audit entries above are preserved verbatim as baseline. See [QA-FIX-01-REPORT.md](QA-FIX-01-REPORT.md) for full evidence.

| Bug ID | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-002` | CONFIRMED (P1 HIGH) | **FIXED AND VERIFIED** | `scripts/phase09-database-tests.mjs` (`H1`), `scripts/qa-fix-01-duckdb-browser-verify.mjs` (PASS 1–5 on real DuckDB-WASM) |
| `GB-QA-003` | CONFIRMED (P1 HIGH) | **FIXED AND VERIFIED** | `scripts/phase09-database-tests.mjs` (`I1`), `scripts/qa-fix-01-duckdb-browser-verify.mjs` (PASS 6 on real IndexedDB), `scripts/mr11-database-tests.mjs` (`T06`) |

- Remaining open P1 bug: `GB-QA-001` (Phase 11A offline Monaco preparation).
- Remaining open database finding: `GB-QA-010` (P3 LOW — `PRAGMA name(val)` read-only syntactic guard bypass). Local Database Studio (`F-P09-01`) remains `PARTIALLY WORKING`.

---

## QA-FIX-02 Remediation Update (2026-12-25)

Historical audit and QA-FIX-01 entries above are preserved verbatim as baseline. See [QA-FIX-02-REPORT.md](QA-FIX-02-REPORT.md) for full evidence.

| Bug ID | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-001` | CONFIRMED (P1 HIGH) | **FIXED AND VERIFIED** | `scripts/qa-fix-02-verify.mjs` (`PASS E2E GB-QA-001`), `scripts/phase11a-storage-offline-tests.mjs` (`C2`, 15/15), `docs/qa/evidence/qa-fix-02-p11a-ready-verified.png`, `docs/qa/evidence/qa-fix-02-offline-ide-saved.png` |
| `GB-QA-004` | CONFIRMED (P2 MEDIUM) | **FIXED AND VERIFIED** | `scripts/qa-fix-02-verify.mjs` (`PASS E2E GB-QA-004` on real `/preview/SEC12345` with strict CSP, `sandbox="allow-scripts"`, `\u003c/script\u003e` escaping, DOM `<script>` `textContent` execution) |
| `GB-QA-005` | CONFIRMED (P2 MEDIUM) | **FIXED AND VERIFIED** | `scripts/qa-fix-02-verify.mjs` (`PASS E2E GB-QA-005` mocked `/api/preview?id=TEST1234` + invalid ID rejection; `href="/app/?fork=SEC12345"`) |
| `GB-QA-006` | CONFIRMED (P2 MEDIUM) | **PARTIALLY FIXED** | `scripts/qa-fix-02-verify.mjs` (`PASS UNIT GB-QA-006`); honest unavailable notice shown because no legacy `HistoryItem[]` writer exists in `src/` |
| `GB-QA-009` | CONFIRMED (P2 MEDIUM) | **FIXED AND VERIFIED** | `scripts/qa-fix-02-verify.mjs` (`PASS UNIT GB-QA-009`: secret blocking before `<form>` creation in `prepareExternalExport`, `openInCodePen`, `openInJsFiddle`) |

- Remaining open P1 bugs: **0**.
- Remaining open P2 bugs: `GB-QA-007` (Monaco cancellation reliability), `GB-QA-008` (COEP test infrastructure false-pass).
- Remaining open P3 bugs: `GB-QA-010`, `GB-QA-011`, `GB-QA-012`, `GB-QA-013`, `GB-QA-014` (`e2e-phase11a-storage-offline.mjs` step 7 `time-machine-modal` flake reproduced during QA-FIX-02 regression run).

---

## QA-FIX-03 Remediation Update (2026-12-25)

Historical audit, QA-FIX-01, and QA-FIX-02 entries above are preserved verbatim as baseline. See [QA-FIX-03-REPORT.md](QA-FIX-03-REPORT.md) for full evidence.

| Bug ID | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-007` | CONFIRMED (P2 MEDIUM) | **FIXED AND VERIFIED** | `scripts/e2e-phase07c-advanced.mjs` (`5/5` consecutive PASS, `0` `Canceled` `pageerror`s), `scripts/qa-fix-03-verify.mjs` (`detachProjectMonacoEditors` unit check) |
| `GB-QA-010` | CONFIRMED (P3 LOW) | **FIXED AND VERIFIED** | `scripts/qa-fix-03-verify.mjs` (14 blocked, 11 allowed), real SQLite WASM (`user_version` remained `0` after rejected PRAGMAs, writable mode set `7`) |
| `GB-QA-011` | CONFIRMED (P3 LOW) | **FIXED AND VERIFIED** | `scripts/qa-fix-03-verify.mjs` (depths 1/25/60 rejected, depth 70 rejected, `BackupDecryptionError` on bad Base64, AES-256-GCM round-trip), `scripts/backup-restore-tests.mjs` (40/40) |
| `GB-QA-012` | CONFIRMED (P3 LOW) | **FIXED AND VERIFIED** | `scripts/qa-fix-03-verify.mjs` (real sandboxed iframe ignored nested child/self/malformed spoofs, accepted authorized parent), `scripts/e2e-phase08-audit.mjs` (4/4) |

- Partially fixed (unchanged): `GB-QA-006` (AI Operations History — honest unavailable notice retained).
- Remaining open P1 bugs: **0**.
- Remaining open P2 bugs: `GB-QA-008` (COEP test infrastructure false-pass — pending QA-FIX-06).
- Remaining open P3 bugs: `GB-QA-013` (mobile clipping — pending QA-FIX-05), `GB-QA-014` (accessibility, bundle, lint warnings, flaky `time-machine-modal` — pending QA-FIX-04/05/06).

---

## QA-FIX-04 Remediation Update (2026-12-25)

Historical audit and QA-FIX-01/02/03 entries above are preserved verbatim as baseline. See [QA-FIX-04-REPORT.md](QA-FIX-04-REPORT.md) for full evidence.

### `GB-QA-014` Sub-Scope Status

| Sub-Scope | Status | Verification Evidence |
| --- | --- | --- |
| Bundle / code-splitting (`SnapshotManagerModal`, `FileTimelinePanel`) | **RESOLVED & VERIFIED (QA-FIX-04)** | `fullstackFeature` static closure `43 -> 40` JS files (`2,725.42 -> 2,659.75 kB` raw, `766.30 -> 746.20 kB` gzip); `fullstackFeature` `788.46 -> 785.60 kB`; `scripts/qa-fix-04-verify.mjs` (Scenarios A–F, `EXIT 0`) |
| CSS duplication investigation & cleanup | **RESOLVED & VERIFIED (QA-FIX-04)** | Eliminated exact byte-for-byte duplicate `fullstackFeature-1-mwkiA8.css` (`7.90 kB` raw / `1.34 kB` gzip) from `WorkbenchShell.tsx:19`; confirmed historical `editor` CSS pair is now single `editor-Cd0CMedU.css` (`127.85 kB`) |
| UI accessibility (`CodeHistoryPage` modals, `StorageAndOfflineModal` tabs, 9 native `<select>`) | **OPEN** | Pending QA-FIX-05 |
| ESLint warning debt (`132` warnings) | **OPEN** | Exact baseline retained (`0` errors, `132` warnings) |
| Test reliability (`e2e-phase11a-storage-offline.mjs` `time-machine-modal` timeout + direct IDB write) | **OPEN** | Reproduced at line 358 during QA-FIX-04 regression; pending QA-FIX-06 |
| Mock IDB `getAll()` infrastructure | **OPEN** | Pending QA-FIX-06 |

- Overall fixed & verified bug count remains **`10`** (`GB-QA-014` is NOT closed as a whole; only its bundle and CSS sub-scopes are resolved).
- Partially fixed (unchanged): `GB-QA-006` (AI Operations History).
- Remaining open bugs: `GB-QA-008` (P2, pending QA-FIX-06), `GB-QA-013` (P3, pending QA-FIX-05), `GB-QA-014` (P3, remaining UI/lint/test/mock sub-scopes).
- Ongoing follow-ups retained: restore Monaco `occurrencesHighlight` after upgrading past `monaco-editor@0.52.2`; stricter engine-level read-only SQL enforcement under `#63`.

---

## QA-FIX-05 Remediation Update (2026-12-25)

Historical audit and QA-FIX-01/02/03/04 entries above are preserved verbatim as baseline. See [QA-FIX-05-REPORT.md](QA-FIX-05-REPORT.md) for full evidence.

| Bug ID | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-013` | CONFIRMED (P3 LOW) | **FIXED AND VERIFIED** | `scripts/qa-fix-05-verify.mjs` (`36/36` responsive matrix checks across `320x568`–`1920x1080` × light/dark, `0` overlaps, `0` outer overflow); `docs/qa/evidence/qa-fix-05-after-dashboard-390-dark.png`, `qa-fix-05-after-ide-390-dark.png` |

### `GB-QA-014` Updated Sub-Scope Status

| Sub-Scope | Status | Verification Evidence |
| --- | --- | --- |
| Bundle / code-splitting (`SnapshotManagerModal`, `FileTimelinePanel`) | **RESOLVED & VERIFIED (QA-FIX-04)** | Preserved intact (`scripts/qa-fix-04-verify.mjs` `EXIT 0`, manifest `ed-ff4b3c9c`) |
| CSS duplication investigation & cleanup | **RESOLVED & VERIFIED (QA-FIX-04)** | Preserved intact (`3` CSS files total; duplicate `workbenchTheme.css` stays removed) |
| UI accessibility (`CodeHistoryPage` dialogs, `StorageAndOfflineModal` tabs, `9/9` native `<select>` -> `VscSelect`) | **RESOLVED & VERIFIED (QA-FIX-05)** | `scripts/qa-fix-05-verify.mjs` (`EXIT 0`), `scripts/e2e-code-history.mjs` (`6/6`), `scripts/e2e-phase04-timeline.mjs` (`8/8` after `zIndex: 100010` portal fix), zero live `<select>` in `src/components/` |
| ESLint warning debt (`129` warnings remaining, `-3` from `132`) | **OPEN** | Exact baseline reduced cleanly via removing `as any` in migrated controls |
| Test reliability (`e2e-phase11a-storage-offline.mjs` historical flake + direct IDB write) | **OPEN** | Passed `9/9` in QA-FIX-05 run; still pending QA-FIX-06 hardening |
| Mock IDB `getAll()` infrastructure | **OPEN** | Pending QA-FIX-06 |

- Overall fully fixed & verified bug count: **`11`** (`GB-QA-001`, `002`, `003`, `004`, `005`, `007`, `009`, `010`, `011`, `012`, `013`). `GB-QA-014` remains **OPEN** for remaining lint/test/mock sub-scopes.
- Partially fixed (unchanged): `GB-QA-006` (AI Operations History).
- Remaining open bugs: `GB-QA-008` (P2, pending QA-FIX-06), `GB-QA-014` (P3, remaining sub-scopes).
- Light-theme follow-up noted: pre-existing active bottom-panel tab `text-[#ffffff]` contrast and `Start WebContainer` button text color in light mode (`qa-fix-05-after-ide-390-light.png`).

---

## QA-FIX-06 Remediation Update (2026-12-25)

Historical audit and QA-FIX-01/02/03/04/05 entries above are preserved verbatim as baseline. See [QA-FIX-06-REPORT.md](QA-FIX-06-REPORT.md) for full evidence.

| Bug ID | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-008` | CONFIRMED (P2 MEDIUM) | **FIXED AND VERIFIED** | `scripts/coep-resource-tests.mjs`: `0/12` executed + `EXIT=1` on unavailable port `49999`; `12/12 PASS` + `EXIT=0` on live `preview-combined.mjs --port=4175` with isolated local COOP/COEP fixture servers and emitted `editor.worker-BGelZEEP.js` |

### `GB-QA-014` Individual Sub-Scope Status

| Sub-Scope | Status | Verification Evidence |
| --- | --- | --- |
| Bundle and code splitting (`SnapshotManagerModal`, `FileTimelinePanel`) | **RESOLVED & VERIFIED (QA-FIX-04)** | Preserved intact (`scripts/qa-fix-04-verify.mjs` `EXIT=0`, manifest `ed-096e78c0`, `70` req / `1` opt) |
| Duplicate CSS investigation | **RESOLVED & VERIFIED (QA-FIX-04)** | Preserved intact (`3` CSS files total; duplicate `workbenchTheme.css` stays removed) |
| Mobile accessibility (`GB-QA-013`) | **RESOLVED & VERIFIED (QA-FIX-05)** | Preserved intact (`scripts/qa-fix-05-verify.mjs` `36` matrix rows, `0` pageerrors, `EXIT=0`) |
| Dialog and tab semantics | **RESOLVED & VERIFIED (QA-FIX-05)** | Preserved intact (`CodeHistoryPage` dialogs, `StorageAndOfflineModal` ARIA tabs) |
| Select migration (`9/9` native `<select>` -> `VscSelect`) | **RESOLVED & VERIFIED (QA-FIX-05)** | Preserved intact; `AiProviderSettingsModal` & `FileTimelineDiffModal` Escape conflict fixed in QA-FIX-06 |
| Interactive select verification | **PARTIAL** | `4/9` live-verified (`ai-provider-model-select`, `CodeHistoryPage` x2, `OutputPanel`, plus `FileTimelineDiffModal`); `5/9` sit in unmounted legacy `SessionManager.tsx` / `SnippetManager.tsx` |
| Light-theme contrast (bottom-panel tab & Start WebContainer button) | **RESOLVED & VERIFIED (QA-FIX-06)** | `scripts/qa-fix-06-verify.mjs`: active tab `14.85:1` light / `14.36:1` dark; Start WebContainer `6.11:1` light & dark (`docs/qa/evidence/qa-fix-06-after-ide-{390,1280}-{light,dark}.png`) |
| E2E reliability (`Phase 11A` + `Phase 07C`) | **RESOLVED & VERIFIED (QA-FIX-06)** | `scripts/e2e-phase11a-storage-offline.mjs` `5/5` consecutive standalone PASS (`EXIT=0`, `0` pageerrors, `0` timeouts); `scripts/e2e-phase07c-advanced.mjs` `5/5` consecutive PASS (`0` `Canceled` errors) |
| Actual offline UI testing (`Phase 02` + `Phase 11A`) | **RESOLVED & VERIFIED (QA-FIX-06)** | Direct-IDB shortcuts replaced with real UI Prepare -> offline Monaco edit -> `Ctrl+S` -> offline reload (`EXIT=0`); fixed real `Vary: Origin` SW cache mismatch via `ignoreVary: true` in `vite.config.ts` |
| Mock IndexedDB (`store.getAll` / `store.getAllKeys`) | **RESOLVED & VERIFIED (QA-FIX-06)** | Implemented in `scripts/audit-harness.mjs` & `scripts/test-project-creation-template-bundle.mjs`; `MOCK_IDB_CONTRACT_OK`, `phase1h` `21/21`, `phase1h1` `33/33`, `phase12` `7/7`, `template-bundle` `43/43` (zero `getAll` warnings) |
| Legacy ESLint warnings (`129` warnings, `0` errors) | **OPEN** | `113` `no-explicit-any`, `9` `only-export-components`, `7` `exhaustive-deps` inventoried in `QA-FIX-06-REPORT.md` |

- Overall fully fixed & verified bug count: **`12`** (`GB-QA-001`, `002`, `003`, `004`, `005`, `007`, `008`, `009`, `010`, `011`, `012`, `013`).
- Partially fixed (unchanged): `GB-QA-006` (AI Operations History honest unavailable notice retained).
- Open: `GB-QA-014` overall remains **OPEN** solely for legacy ESLint warnings (`129`) and unmounted legacy components (`SessionManager`, `SnippetManager`).
- Ongoing follow-ups retained: restore Monaco `occurrencesHighlight` after upgrading past `monaco-editor@0.52.2`; stricter engine-level read-only SQL enforcement under `#63`; Phase 11B `#91` and `#69` not implemented; `waitForFunction(async ...)` audit follow-up in `e2e-phase14-webcontainer-smoke.mjs` and `e2e-phase19-native-runtimes-smoke.mjs`.

---

## QA-FOLLOWUP-01 Remediation Update (2026-12-25)

Historical audit and QA-FIX-01 through QA-FIX-06 entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-01-REPORT.md](QA-FOLLOWUP-01-REPORT.md) for full evidence.

| Bug ID | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-006` | PARTIALLY FIXED (P2 MEDIUM) | **FIXED AND VERIFIED** | Connected `CodeHistoryPage` AI Operations tab to real, project-scoped `aiOperationHistoryStore` integrated at `AssistAgentService`, `AgentEngine`, and `visionToCodeService` boundaries; `scripts/qa-followup-01-verify.mjs` (unit `7/7` + E2E Scenarios A-G, `EXIT=0`, `docs/qa/evidence/qa-followup-01-{empty,operations,detail-modal}.png`), `docs/AI_OPERATIONS_HISTORY.md` |

- Overall fully fixed & verified bug count: **`13`** (`GB-QA-001`, `002`, `003`, `004`, `005`, `006`, `007`, `008`, `009`, `010`, `011`, `012`, `013`).
- Partially fixed bugs: **`0`**.
- Open bugs: **`1`** (`GB-QA-014` overall remains **OPEN** solely for `129` legacy ESLint warnings and `5` unmounted legacy `VscSelect` controls in `SessionManager.tsx` / `SnippetManager.tsx`).
- Ongoing follow-ups retained: legacy ESLint warnings (`129`), `SessionManager`/`SnippetManager` reachability decision, remaining `waitForFunction(async ...)` smoke scripts (`e2e-phase14-webcontainer-smoke.mjs`, `e2e-phase19-native-runtimes-smoke.mjs`), desktop `Ctrl+Plus` reflow zoom verification, restore Monaco `occurrencesHighlight` after upgrading past `monaco-editor@0.52.2`, Issue `#63` broader engine-level read-only SQL enforcement, and Phase 11B `#91` / `#69`.

---

## QA-FOLLOWUP-02 Remediation Update (2026-12-25)

Historical audit and QA-FIX-01 through QA-FOLLOWUP-01 entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-02-REPORT.md](QA-FOLLOWUP-02-REPORT.md) for full evidence.

| Sub-Scope (`GB-QA-014`) | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| Legacy `SessionManager.tsx` reachability (`session-filter-select`, `session-export-format-select`) | UNVERIFIED (unmounted) | **NOT APPLICABLE (OBSOLETE)** | Zero imports in `src/`, absent from `dist/app/assets`, no-op filter stub, global unscoped storage, unsafe URL query serialization; superseded by `multiProjectWorkspaceStore`, `terminalSessionManager`, `ConversationStore`, `SnapshotManagerModal`, `BackupRestoreModal`; preserved untouched |
| Legacy `SnippetManager.tsx` reachability (`snippet-type-filter`, `snippet-category-filter`, `snippet-sort-select`) | UNVERIFIED (unmounted) | **RESOLVED & VERIFIED** | Documented in `CookiePolicyPage.tsx:88-95`; restored via lazy `SnippetManagerModal.tsx` (Command Palette: `Snippets: Open Snippet Manager`) with `snippetStorage.ts`, `LazyChunkBoundary` retry, manifest `ed-d34b0eb3` (`72` req / `1` opt), light/dark contrast fix; `scripts/qa-followup-02-verify.mjs` (`EXIT=0`, Unit 1-5 + E2E A-E, `docs/qa/evidence/qa-followup-02-snippets-{desktop,390-light,390-dark}.png`), live offline E2E (`verify-snippet-offline.mjs`: chunk cached in `gbcoder-app-chunks-cache`, opened/created/reloaded offline, `0` pageerrors), extended actions E2E (`verify-snippet-extra.mjs`: import CSS, reject bad JSON, copy, edit, replace cancel/confirm, Escape), `docs/SNIPPET_MANAGER.md`. Minor non-blocking notes logged in `QA-FOLLOWUP-02-REPORT.md` Section 10. |
| Interactive `VscSelect` verification | PARTIAL (`4/9` active) | **COMPLETE (`7/7` active verified, `2` obsolete N/A)** | All active migrated controls live-verified (`CodeHistoryPage` x2, `OutputPanel`, `ai-provider-model-select`, `SnippetManager` x3, plus `FileTimelineDiffModal`) |
| Legacy ESLint warnings (`129` warnings, `0` errors) | OPEN | **OPEN** | Unchanged (`0` new warnings; `113` `no-explicit-any`, `9` `only-export-components`, `7` `exhaustive-deps`) |

- Overall fully fixed & verified bug count: **`13`** (`GB-QA-001`..`013`).
- Partially fixed bugs: **`0`**.
- Open bugs: **`1`** (`GB-QA-014` overall remains **OPEN** solely for `129` legacy ESLint warnings).
- Continuation verification (2026-12-25): Re-ran all static quality gates (`typecheck`, `lint`, `verify:deploy`, `verify:bundle`, `audit:build-output`, `audit-routes`, `audit-headers`), all 7 unit/integration suites (exact counts logged in `QA-FOLLOWUP-02-REPORT.md` Section 8), all 7 real-browser E2E regression suites, `scripts/qa-followup-02-verify.mjs`, plus live offline and extended SnippetManager browser checks (`0` failures, `0` pageerrors).
- Ongoing follow-ups retained: `129` legacy ESLint warnings, minor SnippetManager a11y/label polish & `VSCodeMode.tsx:4469` tautological guard cleanup, marketing blog copy alignment (`apps/marketing/src/i18n/blog.ts:262-310`), authorized retirement of `SessionManager.tsx` / `sessionDataService.ts`, remaining `waitForFunction(async ...)` smoke scripts (`e2e-phase14-webcontainer-smoke.mjs`, `e2e-phase19-native-runtimes-smoke.mjs`), desktop `Ctrl+Plus` reflow zoom verification, restore Monaco `occurrencesHighlight` after upgrading past `monaco-editor@0.52.2`, Issue `#63` broader engine-level read-only SQL enforcement, and Phase 11B `#91` / `#69`.

---

## QA-FOLLOWUP-03A Remediation Update (2026-12-26)

Historical audit and QA-FIX-01 through QA-FOLLOWUP-02 entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-03A-REPORT.md](QA-FOLLOWUP-03A-REPORT.md) for full evidence.

| Sub-Scope (`GB-QA-014` / Follow-Up) | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| Snippet modal accessibility (focus trap, initial focus, restore, Command Palette steal) | OPEN (minor gap) | **RESOLVED & VERIFIED** | `SnippetManagerModal.tsx` (`autoFocus` + `rAF` guard, `Tab`/`Shift+Tab` trap, `Escape` dropdown-first, safe non-palette restore) + `VSCodeMode.tsx` `CommandPalette` `onClose` guard; `scripts/qa-followup-03a-verify.mjs` Scenario A (`EXIT=0`) |
| Snippet tab & list/grid control semantics | OPEN (minor gap) | **RESOLVED & VERIFIED** | `SnippetManagerModal.tsx` ARIA `tablist`/`tab`/`tabpanel`, roving `tabIndex`, Arrow/Home/End nav; `SnippetManager.tsx` `role="group"`, `aria-label`, `aria-pressed`, `Clear search` `aria-label`; `scripts/qa-followup-03a-verify.mjs` Scenario A |
| Replacement naming (`Replace All` -> `Replace Current File`) | OPEN (misleading label) | **RESOLVED & VERIFIED** | `SnippetManager.tsx` menu & card renamed `Replace Current File`; `VSCodeMode.tsx` in-app `role="alertdialog"` names exact `targetPath` + `projectName` + snippet; undoable `executeEdits`; `scripts/qa-followup-03a-verify.mjs` Scenario B (`qa-followup-03a-replace-confirm.png`) |
| Project ownership validation (tautological `originProjectId`) | OPEN (defective guard) | **RESOLVED & VERIFIED** | `validateSnippetMutationScope` in `src/services/snippets/snippetStorage.ts` enforced against live refs across Quick Insert & Replace Current File (including switch race cancellation); `scripts/qa-followup-03a-verify.mjs` Unit 1 + Scenario C |
| Snippet user & marketing documentation | OPEN (drift) | **RESOLVED (EN) / PARTIAL (i18n)** | `docs/SNIPPET_MANAGER.md` & EN `apps/marketing/src/i18n/blog.ts` (`reusable-code-snippets-and-developer-velocity`) corrected; 8 translated locales (`es`/`nl`/`fr`/`ja`/`ko`/`zh`/`ru`/`pt`) retained pending localization sync |
| Persistent snippet regression coverage | OPEN (scratch-only) | **RESOLVED & VERIFIED** | Promoted into `scripts/qa-followup-03a-verify.mjs` (Unit 1-4 + Scenarios A-E, including offline cold-open/create/reload, `EXIT=0`, `0` pageerrors, 5 distinct PNGs) |
| Async `waitForFunction` test integrity | OPEN (3 scripts) | **RESOLVED & VERIFIED** | Fixed `qa-fix-04-verify.mjs:473` (plus arg order lines `476`/`478`), `e2e-phase14-webcontainer-smoke.mjs:150`, `e2e-phase19-native-runtimes-smoke.mjs:193`; `0` matches across `scripts/*.mjs` (`PASS UNIT 2`) + `pollUntil` false-pass test (`PASS UNIT 4`) |
| Runtime smoke tests (`e2e-phase14`, `e2e-phase19`) | PENDING | **BLOCKED / TIMEOUT (120s)** | Both preview servers started cleanly (`:4199`, `:4203`) but WebContainer boot / remote ZIP download exceeded `120s` cap in headless env (no false PASS) |
| Desktop native `Ctrl+Plus` reflow zoom | PENDING | **NOT RUN (ENV-LIMITED)** | Headless Chromium probe returned `changed: false`; CDP `Emulation.setPageScaleFactor` 200% remains verified in `qa-fix-06-verify.mjs` |
| Legacy ESLint warnings (`129` warnings, `0` errors) | OPEN | **OPEN (QA-FOLLOWUP-03B)** | Unchanged (`113` `no-explicit-any`, `9` `only-export-components`, `7` `exhaustive-deps`) |

- Overall fully fixed & verified original bug count: **`13/14`** (`GB-QA-001`..`013`).
- Partially fixed bugs: **`0`**.
- Open bugs: **`1`** (`GB-QA-014` solely for `129` legacy ESLint warnings, assigned to `QA-FOLLOWUP-03B`).
- Retained follow-ups: `QA-FOLLOWUP-03B` (ESLint warnings), 8 non-English `blog.ts` snippet translations, Scenario A post-`rAF` focus assert enhancement, desktop native reflow zoom, `e2e-phase14` / `e2e-phase19` in non-capped full runtime env, Monaco `occurrencesHighlight` restoration post-`0.52.2`, Issue `#63` broader engine-level read-only SQL enforcement, optional authorized retirement of `SessionManager.tsx` / `sessionDataService.ts`, and Phase 11B `#91` / `#69`.

---

## QA-FOLLOWUP-03B Remediation Update (2026-12-26)

Historical audit and QA-FIX-01 through QA-FOLLOWUP-03A entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-03B-REPORT.md](QA-FOLLOWUP-03B-REPORT.md) and [ESLINT-REMEDIATION-MATRIX.json](ESLINT-REMEDIATION-MATRIX.json) for full evidence.

| Bug ID / Sub-Scope | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| `GB-QA-014` (remaining `129` ESLint warnings: `113` `no-explicit-any`, `9` `only-export-components`, `7` `exhaustive-deps`) | OPEN (P3 LOW) | **FIXED AND VERIFIED** | Genuine Batch A/B/C remediation across 34 files, `0` suppressions added; `npm run lint` `EXIT=0` (`0` errors, `0` warnings), `npx eslint . -f json` `FINAL_JSON_ERRORS=0 FINAL_JSON_WARNINGS=0`, `npm run typecheck` `EXIT=0`, production build `EXIT=0` (`ed-5a313c9d`), 18/18 unit/AI/DB/security suites + 17/17 browser/route/header/COEP suites PASS (`qa-followup-01-verify.mjs` PASS standalone) |
| Snippet Manager focus-restoration test (`rAF` stability) | PARTIAL (immediate check saw `BODY`) | **RESOLVED & VERIFIED** | `scripts/qa-followup-03a-verify.mjs` Scenario A `assertRestoredToMonaco` bounded polling verified stable `TEXTAREA` inside `.monaco-editor` on both `Escape` and Close button (`EXIT=0`) |
| 8 non-English `blog.ts` snippet entries (`es`/`nl`/`fr`/`ja`/`ko`/`zh`/`ru`/`pt`) | PARTIAL | **RESOLVED & VERIFIED** | Updated in each locale's native language; all 9/9 built `<article>` bodies contain `gb-coder-snippets` and zero legacy `IndexedDB`/`TM_FILENAME`/`CURRENT_YEAR`/`IntelliSense` claims |

- Overall fully fixed & verified original bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`).
- Partially fixed bugs: **`0`**.
- Open bugs: **`0`**.
- Independently tracked follow-ups (not defects closed by ESLint zero): Monaco `occurrencesHighlight` restoration post-`0.52.2`, interactive desktop `Ctrl+Plus` reflow zoom verification, live WebContainer / native runtime smoke tests (`e2e-phase14`, `e2e-phase19`), Issue `#63` broader engine-level read-only SQL enforcement, live external integrations (paid BYOK, Supabase, Redis/GitHub), optional authorized retirement of `SessionManager.tsx` / `sessionDataService.ts`, and Phase 11B `#91` / `#69`.

---

## QA-FOLLOWUP-04 Remediation Update (2026-12-26)

Historical audit and QA-FIX-01 through QA-FOLLOWUP-03B entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-04-REPORT.md](QA-FOLLOWUP-04-REPORT.md) for full evidence.

| Item | Previous Status | Remediation Status | Verification Evidence |
| --- | --- | --- | --- |
| Monaco `occurrencesHighlight` restoration (`GB-QA-007` follow-up) | Workaround (`'off'` on `monaco-editor@0.52.2`) | **RESTORED & VERIFIED (`0.58.0`)** | `monaco-editor@0.58.0` fixes `WordHighlighter.runDelayer.trigger()` unhandled `Canceled` rejections and memory leaks; restored `occurrencesHighlight: 'singleFile'`; `scripts/qa-followup-04-verify.mjs` **`5/5` consecutive runs PASS** (`0` `pageerror`s, `0` unhandled rejections, `0` bleed) + Scenario E offline HTML highlight PASS (`docs/qa/evidence/qa-followup-04-{word-highlight,offline-editor}.png`) |
| `VSCodeMode.tsx` `dirtyPathsMirrorRef` in-place `Set` mutation (newly discovered) | Hidden pre-existing bug | **FIXED & VERIFIED** | Cloned `new Set(...)` at all 7 mutation sites before calling `setDirtyPaths`, preventing `CloseAllProjectsModal` from displaying dirty reopened projects as `Clean`; verified in `qa-followup-04-verify.mjs` Scenario D (`5/5 PASS`) |
| Upstream `monaco-editor@0.56.0`/`0.58.0` `LineTokens` rapid-typing error (new observation) | N/A | **OPEN (UPSTREAM)** | `e2e-phase02-offline.mjs` passed 6/6 functional checks but emitted 2 `Token length and text length do not match!` `pageerror`s during 0ms-delay `Control+A` + `keyboard.type('<!-- ... -->')` |
| Transitive `dompurify@3.4.17` advisories (`npm audit --omit=dev`) | N/A | **OPEN (UPSTREAM)** | `2 vulnerabilities (1 moderate, 1 high)` (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`, down from `10` on `0.56.0`'s `3.4.8`); no forced overrides applied |
| Pre-existing test timing races (`e2e-phase04-timeline.mjs`, `e2e-phase11a-storage-offline.mjs`) | N/A | **OPEN (TEST)** | `e2e-phase04-timeline.mjs` line 311 raced enabled 2s autosave (`8/8` passed on `0.56.0`); `e2e-phase11a-storage-offline.mjs` step 8 pressed `Ctrl+S` before Playwright typing finished |

- Overall fully fixed & verified original bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged.
- Partially fixed original bugs: **`0`**. Open original bugs: **`0`**.
- Build/quality gates on `monaco-editor@0.58.0`: `typecheck` `EXIT=0` (`0` errors), `lint` `EXIT=0` (`0` errors, `0` warnings), `verify:deploy` `EXIT=0`, `build` `EXIT=0` (with `NODE_OPTIONS=--max-old-space-size=4096`), `verify:bundle` `EXIT=0` (`568.5 kB` / `171.8 kB` gzip JS; `187.3 kB` / `35.9 kB` gzip CSS), `audit:build-output` `15/15 PASS`, `git diff --check` `EXIT=0`, offline manifest `ed-bb04909a` (`74` req / `1` opt, `0` missing, `editor.main` and Monaco CSS excluded from SW precache).
- Independently tracked follow-ups retained: `NODE_OPTIONS=--max-old-space-size=4096` CI/script configuration, `LineTokens` upstream race, `dompurify <=3.4.18` upstream bump, optional `ts.worker` offline JS/TS semantic highlighting, interactive desktop `Ctrl+Plus` reflow zoom verification, live WebContainer / native runtime smoke tests (`e2e-phase14`, `e2e-phase19`), Issue `#63` broader engine-level read-only SQL enforcement, live external integrations, optional legacy `SessionManager.tsx` / `sessionDataService.ts` retirement, and Phase 11B `#91` / `#69`.

---

## QA-FOLLOWUP-04B Remediation Update (2026-12-26)

Historical audit and QA-FIX-01 through QA-FOLLOWUP-04 entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-04B-REPORT.md](QA-FOLLOWUP-04B-REPORT.md) and [QA-FOLLOWUP-04B-RESULTS.json](QA-FOLLOWUP-04B-RESULTS.json) for full evidence.

| ID | Severity | Affected Feature | Status | Summary & Verification Evidence |
| --- | --- | --- | --- | --- |
| `GB-QA-015` | HIGH | Monaco transitive `dompurify@3.4.17` (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`) | **BLOCKED BY UPSTREAM** | Both `monaco-editor@0.58.0` and `0.59.0-dev-20261226` declare `dompurify: "3.4.17"` and vendor an 84,404-byte copy inside `esm/vs/base/browser/dompurify/dompurify.js` (so a bare `npm` override would falsely silence `npm audit` while shipping `3.4.17`). `SAFE_FOR_TEMPLATES` defaults to `false` and is never enabled in Monaco or GB Coder `src/`. Real-browser hover XSS check in `scripts/qa-followup-04b-verify.mjs` E2E 3 passed (`script=false`, `onerror=false`, `remoteImg=false`). Retained open pending upstream Monaco patch. |
| `GB-QA-016` | MEDIUM | Monaco `LineTokens` mismatch during rapid HTML `Ctrl+A` replacement | **BLOCKED BY UPSTREAM** | Isolated pure-Monaco `0.58.0` esbuild repro (zero React/GB Coder) reproduced `Token length and text length do not match!` at `lineTokens.js:64` when replacing multiline HTML via `Ctrl+A` + `<` with `suggestOnTriggerCharacters` and `autoClosingBrackets` active (disappears with either off or Backspace first). `scripts/e2e-phase02-offline.mjs` passed 6/6 functional checks on all 5 runs but emitted 2 `pageerror`s on 5/5 consecutive runs (`EXIT=1`). Retained open pending upstream Monaco fix. |
| `GB-QA-017` | HIGH | `VSCodeMode.tsx` `persistWorkspaceNow` save pipeline race | **FIXED AND VERIFIED** | Discovered during 5x `e2e-phase11a-storage-offline.mjs`: Runs 2 and 4 timed out with `last="UNTOUCHED_11A"` after pressing `Ctrl+S` immediately once Monaco's model showed `OFFLINE_UI_SAVED_11A`. Root cause: `handleChange` only called async `onChangeFile` without updating `projectFilesMirrorRef.current`, and `persistWorkspaceNow` did not flush the live active Monaco model (plus mutated `dirtyPathsMirrorRef.current.clear()` in place). Fixed in `src/components/vscode/VSCodeMode.tsx` with verified live-model flush, synchronous mirror update, and immutable `new Set()`. `e2e-phase11a-storage-offline.mjs` improved from `3/5` to **`5/5 PASS`** (`EXIT=0`). |
| `GB-QA-018` | MEDIUM | Cold offline JS/TS file open `: Event` `pageerror`s (`ts.worker` optional asset) | **FIXED AND VERIFIED** | `monaco-editor@0.58.0`'s `tsMode.js` `WorkerManager` creates `new Worker(new URL('ts.worker.js', import.meta.url))` directly, bypassing `MonacoEnvironment.getWorker`, and Playwright `ctx.setOffline(true)` leaves `navigator.onLine === true`. Added explicit `optional-ts-worker` offline prep item (`offlineReadinessService.ts`) and CacheStorage + lightweight `HEAD` reachability guard (`monacoWorkers.ts`, `monacoTheme.ts`, `WorkbenchEditorArea.tsx`) using public `setModeConfiguration`. `qa-followup-04-verify.mjs` Scenario E passed with **`pageErrors=0`**, `syntaxTokens=21`, `jsOptionalTsWorkerHl=6`, `optionalMissing=4`; `qa-followup-04b-verify.mjs` E2E 4 verified prepared optional `ts.worker` offline JS semantic highlighting (`decs=6`, `0` pageerrors, `0` rejections). |
| Task C | LOW (TEST) | `scripts/e2e-phase04-timeline.mjs` autosave timing race | **FIXED AND VERIFIED** | Separated Scenario A (manual save, autosave explicitly disabled) from new Scenario B (`E2E 4B`: autosave enabled, waits for `gb-coder:autosave-complete` after reload and verifies IndexedDB persistence) while keeping all 8 original checks. **`5/5 PASS`** (`EXIT=0`). |
| Task E | MEDIUM (BUILD) | Production build Node heap limit (`>2 GB` default OOM) | **FIXED AND VERIFIED** | Added cross-platform `resolveViteBuildNodeOptions()` in `scripts/build-unified.mjs` using `os.totalmem()` (`Math.max(2560, Math.min(4096, Math.floor(totalMemMb * 0.65)))`), preserving higher explicit `--max-old-space-size` and applying only to the Vite IDE child build. Standard `npm run build` succeeded without manual `NODE_OPTIONS` (`EXIT=0`, `179,184ms`). |

- Original reported QA bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` partially fixed, `0` open).
- Newly tracked follow-up items in QA-FOLLOWUP-04B: **`4` fixed & verified** (`GB-QA-017`, `GB-QA-018`, Task C, Task E), **`2` open / blocked by upstream** (`GB-QA-015` vendored `dompurify@3.4.17`, `GB-QA-016` Monaco `LineTokens`).
- Security audit (`npm audit --omit=dev`): `2 vulnerabilities (1 moderate, 1 high)` — unchanged (`apps/marketing`: `0`).
- Independently tracked items outside this phase remain open: live WebContainer (`e2e-phase14`), native WASM runtime (`e2e-phase19`), live BYOK provider inference, live Supabase auth/cloud projects, live Redis/GitHub remote integrations, interactive desktop `Ctrl+Plus` reflow zoom verification, Issue `#63` engine-level read-only SQL enforcement, optional legacy `SessionManager.tsx` / `sessionDataService.ts` retirement, and Phase 11B `#91` / `#69`.

---

## QA-FOLLOWUP-04C Remediation Update (2026-12-26)

Historical audit and QA-FIX-01 through QA-FOLLOWUP-04B entries above are preserved verbatim as baseline. See [QA-FOLLOWUP-04C-REPORT.md](QA-FOLLOWUP-04C-REPORT.md) and [QA-FOLLOWUP-04C-RESULTS.json](QA-FOLLOWUP-04C-RESULTS.json) for full evidence.

| ID | Severity | Previous Status | QA-FOLLOWUP-04C Status | Summary & Verification Evidence |
| --- | --- | --- | --- | --- |
| `GB-QA-015` | HIGH | BLOCKED BY UPSTREAM | **BLOCKED BY UPSTREAM — CONFIGURATION NOT OBSERVED** | Independently verified `monaco-editor@0.58.0` (`latest`) and `0.59.0-dev-20261226` (`next`) both declare `dompurify: "3.4.17"` and vendor an 84,402-char copy at `esm/vs/base/browser/dompurify/dompurify.js`. `domSanitize.js` (only importer) freezes `defaultDomPurifyConfig` without `SAFE_FOR_TEMPLATES`, never accepts caller `SAFE_FOR_TEMPLATES`, and omits `<form>` from `basicMarkupHtmlTags`. `editor.main-BQeq-g5W.js` is the only emitted JS file containing `SAFE_FOR_TEMPLATES` (`cd=H.SAFE_FOR_TEMPLATES\|\|!1`). Both hover XSS and completion-documentation XSS fixtures passed (`scriptRan=false`, `hasScriptTag=false`, `hasOnerror=false`). No forced override applied; no owner risk acceptance inferred. |
| `GB-QA-016` | MEDIUM | BLOCKED BY UPSTREAM | **MITIGATED IN APPLICATION — UPSTREAM BUG REMAINS** | Stack trace confirmed `_refilterCompletionItems` + `getWordAtPosition` -> `LineTokens` (`lineTokens.js:64`). Probed scoped HTML-only options in real GB Coder: `autoSurround: 'never'` eliminated both `LineTokens` errors (`2 -> 0`) **and** fixed trailing `>` text corruption (`<!-- ... -->>` -> `<!-- ... -->`) while keeping `suggestOnTriggerCharacters: true`, `autoClosingBrackets`, `occurrencesHighlight: 'singleFile'`, manual `Ctrl+Space` completion (`4` rows), and all non-HTML `autoSurround` intact. Applied in `WorkbenchEditorArea.tsx` and `CodeEditor.tsx`. `scripts/e2e-phase02-offline.mjs` improved from `0/5` to **`5/5 PASS`** (`EXIT=0`). Underlying upstream Monaco `0.56.0`–`0.58.0` bug remains documented. |
| `GB-QA-017` | HIGH | FIXED AND VERIFIED | **FIXED AND VERIFIED** | Preserved live-model flush in `persistWorkspaceNow`, synchronous `projectFilesMirrorRef` update in `handleChange`, and immutable `new Set()`. Verified via 5/5 immediate zero-delay `Ctrl+S` stress iterations (`savedLen === expectedLen === 48`, `0` pageerrors), `editor-persistence` (`40/40`), `workspace-reliability` (`25/25`), `workspace-coordination` (`13/13`), `e2e-phase11a-storage-offline` (`9/9`), and `e2e-phase07c-advanced` (`5/5`). |
| `GB-QA-018` | MEDIUM | FIXED AND VERIFIED | **FIXED AND VERIFIED** | 5-state capability matrix proved cold offline without `ts.worker` falls back to textual `wordHighlightText` (`workerResponded=false`, `diagnosticsCount=0`) while prepared offline with `ts.worker` runs real semantic worker (`wordHighlightStrong` + `wordHighlightText`, `diagnosticsCount=1`, `suggestItems=12`, `0` pageerrors). Reconciled `optionalMissing=4` as failed request events (`HEAD ts.worker` + `GET typescript-compiler` x2 loads), not 4 manifest assets (manifest has `1` optional asset). Added reload-after-reconnect note in `offlineReadinessService.ts`. |
| Phase 03 offline flake | TEST/INFRA | Intermittent (1x `4` `Event` errors) | **VERIFIED (`5/5 PASS`)** | `scripts/e2e-phase03-checkpoints.mjs` passed **`5/5` consecutive runs** (`EXIT=0`, `0` pageerrors, `26.0s–33.1s`). |
| `qa-fix-05` selector flake | TEST/INFRA | Intermittent (1x timeout) | **VERIFIED (`3/3 PASS`)** | `scripts/qa-fix-05-verify.mjs` passed **`3/3` consecutive runs** (`EXIT=0`, `36` matrix rows, `0` pageerrors, `17.6s–18.7s`). |

- Original reported QA bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` open).
- Post-audit findings: `4` fixed & verified (`GB-QA-017`, `GB-QA-018`, Task C, Task E-04B), `1` mitigated in application with upstream bug remaining (`GB-QA-016`), `1` blocked by upstream with vulnerable configuration not observed (`GB-QA-015`).
- Security audit: `npm audit --omit=dev` & `npm audit`: `2 vulnerabilities (1 moderate, 1 high)`; `apps/marketing`: `0`.
- Recommendation: **`READY FOR FINAL COMPREHENSIVE QA AUDIT — WITH DOCUMENTED UPSTREAM BLOCKERS`** (not security approval, release approval, owner risk acceptance, or Phase 11B authorization).

---

## FINAL-QA-FIX-01 Remediation Update (2026-12-26)

Historical entries above are preserved verbatim. See [FINAL-QA-FIX-01-REPORT.md](FINAL-QA-FIX-01-REPORT.md), [FINAL-QA-FIX-01-RESULTS.json](FINAL-QA-FIX-01-RESULTS.json), and [FINAL-FEATURE-TEST-MATRIX-REVISED.md](FINAL-FEATURE-TEST-MATRIX-REVISED.md) for full evidence against build `ed-a721aab9` (starting commit `247d928c`, HEAD `1ef3d076`).

| ID | Severity | Previous Status | FINAL-QA-FIX-01 Status | Summary & Verification Evidence |
| --- | :---: | --- | --- | --- |
| `GB-QA-020` | P2 | OPEN (NEW) | **FIXED AND VERIFIED** | Portaled `ProjectCardItem.tsx` dropdown menu to `document.body` (`zIndex: 100010`, collision-aware `useLayoutEffect` placement, `menuPopupRef` outside-click check, Arrow/Home/End keys, `Escape` focus restore). Verified `10/10` viewport×theme matrix (`0` interception, `0` overflow, `0` pageerrors) and **`5/5` `scripts/e2e-phase06-dashboard.mjs` runs PASS** (`EXIT=0`). |
| `GB-QA-019` | P3 | OPEN (NEW, TEST) | **FIXED AND VERIFIED (TEST)** | Moved `localStorage.setItem('gb-coder-autosave-enabled', 'false')` before `page.reload()` in `scripts/e2e-phase04-timeline.mjs:220-226`. Verified **`5/5` `scripts/e2e-phase04-timeline.mjs` runs PASS** (`EXIT=0`, incl. `E2E 4B`). |
| `GB-QA-021` | P3 | NOT RUN (`F-CORE-21c`) | **OPEN (NEW)** | `ExternalLibraryManager`: dark-theme unreadable contrast (`bg-bright-white dark:bg-dark-gray`), squeezed right-panel URL wrapping 1 char/line (missing `min-w-0`), missing `localStorage` persistence (`App.tsx:891-894`), allows duplicate custom URLs without scheme check (`ExternalLibraryManager.tsx:68-78`), missing `Escape` close & dialog ARIA, mounted only in legacy `about`/`history`/`contact` views (`App.tsx:3769,3826,3887`), literal `\\n` in `externalLibraryService.ts:117,124`. Screenshot: `docs/qa/evidence/final-qa-fix-01/external-library-manager.png`. |
| `GB-QA-022` | P3 | NOT RUN (`F-CORE-21d`) | **OPEN (NEW)** | `KeyboardShortcutsHelp`: missing `role="dialog"` / `aria-modal="true"` / close `aria-label` (`KeyboardShortcutsHelp.tsx:110-127`) and displays stale Standard-Editor labels (`Ctrl+K`, `Ctrl+Shift+E` Export, `Ctrl+Shift+X`, `Ctrl+Shift+F` at lines `55,57,78,79`) instead of active VS Code IDE bindings. Screenshot: `docs/qa/evidence/final-qa-fix-01/keyboard-shortcuts-help.png`. |

- Original reported QA bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` reopened).
- Reconciled original 48-feature verification rate: **`41/46 = 89.1%`** (`F-CORE-01` and `F-P04-01` promoted to `VERIFIED WORKING`; `F-CORE-21` reconciled to `PARTIALLY WORKING`).
- Active upstream/mitigated findings unchanged: `GB-QA-015` (P1, upstream blocked, owner review required), `GB-QA-016` (P2, mitigated).
- Recommendation: **`A. LOCAL REMEDIATION COMPLETE — OWNER REVIEW REQUIRED BEFORE PHASE 11B`**.

---

## FINAL-QA-FIX-02 Remediation Update (2026-12-26)

Historical entries above are preserved verbatim. See [FINAL-QA-FIX-02-REPORT.md](FINAL-QA-FIX-02-REPORT.md), [FINAL-QA-FIX-02-RESULTS.json](FINAL-QA-FIX-02-RESULTS.json), and [FINAL-FEATURE-TEST-MATRIX-V3.md](FINAL-FEATURE-TEST-MATRIX-V3.md) for full evidence against build `ed-00a0d7dd` (starting commit `abec1c07`, HEAD `d9650d6b`).

| ID | Severity | Previous Status | FINAL-QA-FIX-02 Status | Summary & Verification Evidence |
| --- | :---: | --- | --- | --- |
| `GB-QA-021` | P3 | OPEN (NEW) | **FIXED AND VERIFIED** | Exposed `External Libraries: Manage External Libraries` in VS Code Command Palette (lazy chunk `ExternalLibraryManager-D3P_qXSX.js`), added project-scoped IndexedDB persistence (`ProjectRecord.externalLibraries`, sanitized in `projectDatabase.ts`, `backupExportService.ts`, `backupRestoreService.ts`), shared HTTPS/duplicate/cap validator (`externalLibraryValidation.ts`), real `\n` newlines & attribute escaping across `externalLibraryService.ts`, `staticServerAdapter.ts`, `projectArchiveService.ts`, `projectExport.ts`, opaque `sandbox="allow-scripts"` preserved, unsupported project-type notice, full dialog ARIA/focus-trap/`Escape` restore (fixing `document.body` focus capture), theme tokens, responsive layout. Verified `scripts/final-qa-fix-02-verify.mjs`: unit PASS, `3/3` workflow, `3/3` isolation + React disabled notice, offline persist/remove PASS, `10/10` real dark/light matrix (`0` overflow, `0` pageerrors). Strict `vercel.json` CSP preserved unweakened (note recorded for owner review). |
| `GB-QA-022` | P3 | OPEN (NEW) | **FIXED AND VERIFIED** | Created shared active shortcut source of truth (`src/constants/keyboardShortcuts.ts`), removed all stale Standard-Editor labels (`Open Export & Share`, `Explain selected code`, `Find and Fix`, `Run in Sandbox`, `Save screenshot`, `Toggle Validator`, `Ctrl+K Z`, `Run preview`), preserved `Ctrl+Shift+E` Explorer/non-IDE collision resolution, added `Preferences: Show Keyboard Shortcuts` to Command Palette, guarded `VSCodeMode` & `useAppShortcuts` against firing inside open dialogs, full dialog ARIA/focus-trap/`Escape` restore, theme tokens, responsive layout. Verified `scripts/final-qa-fix-02-verify.mjs`: unit PASS, `3/3` workflow, `10/10` real dark/light matrix (`0` overflow, `0` pageerrors). |

- Original reported QA bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` reopened).
- Reconciled original 48-feature verification rate: **`42/46 = 91.3%`** (`F-CORE-21` promoted from `PARTIALLY WORKING` to `VERIFIED WORKING`).
- Active upstream/mitigated findings unchanged: `GB-QA-015` (P1, upstream blocked, owner review required), `GB-QA-016` (P2, mitigated).
- Recommendation: **`A. ALL ACTIONABLE LOCAL QA FINDINGS RESOLVED — OWNER REVIEW REQUIRED BEFORE PHASE 11B`**.

---

## Phase 11B Remediation Update (2026-12-27)

Historical entries above are preserved verbatim. See [PHASE-11B-REPORT.md](PHASE-11B-REPORT.md), [PHASE-11B-RESULTS.json](PHASE-11B-RESULTS.json), and [PHASE-11B-FEATURE-MATRIX.md](PHASE-11B-FEATURE-MATRIX.md) for full evidence against build `ed-16084e0e` (starting commit `0e3cd39b`, HEAD `3bc5adc3`).

| ID | Severity | Previous Status | Phase 11B Status | Summary & Verification Evidence |
| --- | :---: | --- | --- | --- |
| `GB-QA-023` | P2 | NEW (Phase 11B E2E) | **FIXED AND VERIFIED** | `ConversationStore` wrote `gbcoder_ai_sessions_guest-proj-*` to `localStorage` during guest mode. Guarded `ConversationStore` plus `runtimeTrust`, `livePreviewChannel`, `editorConflictService`, `auditHistoryStore`, and `gitRemoteService` against `guest-` IDs. Verified `0` leaks in `scripts/e2e-phase11b-guest-session.mjs` (`17/17 PASS`). |
| `GB-QA-024` | P3 | NEW (Phase 11B E2E) | **FIXED AND VERIFIED** | `BrowserStorageLabModal` passed `data-testid` instead of `testId` to `VscBadge`. Fixed prop name; verified in `scripts/e2e-phase11b-storage-lab.mjs` (`14/14 PASS`). |
| `GB-QA-025` | P3 | NEW (Phase 11B E2E) | **FIXED AND VERIFIED** | `BrowserStorageLabModal` initial-focus effect re-ran when closing nested dialogs (`confirmClearOpen`/`importOpen`/`editorMode`), stealing focus to Close button. Split initial-focus capture/placement into `[isOpen, onRestoreFocus]` effect. Verified `LAB-18` in `scripts/e2e-phase11b-storage-lab.mjs` (`14/14 PASS`). |

- Original reported QA bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` reopened).
- Updated original 48-feature totals: **`43` verified working**, **`2` partially working** (`F-CORE-04`, `F-P11B-02`), **`3` blocked from verification** (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`), **`0` broken**, **`0` not implemented** (`43 / 48 = 89.6%`).
- Active upstream/mitigated findings unchanged: `GB-QA-015` (P1, upstream blocked, owner approved local development only), `GB-QA-016` (P2, mitigated).
- Recommendation: **`B. PHASE 11B PARTIALLY COMPLETE — ADDITIONAL WORK REQUIRED`** (owner confirmation needed on simulated-only Issue #69 scope).

---

## Phase 11B-FOLLOWUP Remediation Update (2026-12-27)

Historical entries above are preserved verbatim. See [PHASE-11B-FOLLOWUP-REPORT.md](PHASE-11B-FOLLOWUP-REPORT.md), [PHASE-11B-FOLLOWUP-RESULTS.json](PHASE-11B-FOLLOWUP-RESULTS.json), and [PHASE-11B-FEATURE-MATRIX-REVISED.md](PHASE-11B-FEATURE-MATRIX-REVISED.md) for full evidence against observed HEAD `88d67637` (build `2026-12-27T11:00:45.968Z`).

| ID | Severity | Previous Status | Phase 11B-FOLLOWUP Status | Summary & Verification Evidence |
| --- | :---: | --- | --- | --- |
| `GB-QA-026` | P2 | NEW (`ACTUAL-23` E2E) | **FIXED AND VERIFIED** | Nested `role="alertdialog"` Escape race between `BrowserStorageLabModal` (`actualNestedOpen` state) and `ActualProjectStoragePanel` passive `useEffect` caused the second `Escape` press to be ignored right after closing the confirmation dialog. Replaced state with synchronous `actualNestedOpenRef`, called `onNestedDialogChange?.(false)` synchronously on Escape, added unmount cleanup, and isolated Escape handling by `labMode`. Verified in `scripts/e2e-phase11b-actual-storage.mjs` (`ACTUAL-23 PASS`, `30/30`). |
| `GB-QA-027` | P3 | NEW (Visual Review) | **OPEN (POLISH)** | `BrowserStorageLabModal` header subtitle reads `(isolated virtual lab state, never exposes parent origin storage)` even when **Actual Project Storage** mode is active. Cosmetic copy nit only; scope info card clearly identifies real backend and store. |
| `GB-QA-028` | P3 | NEW (Visual Review) | **OPEN (POLISH)** | `ActualProjectStoragePanel` table uses `table-fixed` + `break-all`, wrapping words tightly on `390x844` mobile viewports (`docs/qa/evidence/phase11b-followup/actual-storage-390x844-*.png`). Zero horizontal overflow (`0px`) across all 10 viewport x theme checks. |

- Original reported QA bug count: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` reopened).
- Updated original 48-feature totals: **`44` verified working** (`F-P11B-02` handoff scope verified; full GitHub issue body unavailable), **`1` partially working** (`F-CORE-04`), **`3` blocked from verification** (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`), **`0` broken**, **`0` not implemented** (`44 / 48 = 91.7%`).
- Active upstream/mitigated findings unchanged: `GB-QA-015` (P1, upstream blocked, owner approved local development only), `GB-QA-016` (P2, mitigated).
- Recommendation: **`A. PHASE 11B HANDOFF SCOPE COMPLETE — READY FOR PHASE 12 LOCAL DEVELOPMENT`**.

---

## Phase 12 Remediation Update (2026-12-27)

Historical entries above are preserved verbatim. See [PHASE-12-REPORT.md](PHASE-12-REPORT.md), [PHASE-12-RESULTS.json](PHASE-12-RESULTS.json), and [PHASE-12-FEATURE-MATRIX.md](PHASE-12-FEATURE-MATRIX.md) for full evidence against build commit `c760bc6c`.

| ID | Severity | Previous Status | Phase 12 Status | Summary & Verification Evidence |
| --- | :---: | --- | --- | --- |
| `GB-QA-027` | P3 | OPEN (POLISH) | **FIXED AND VERIFIED** | Updated `BrowserStorageLabModal` header subtitle to reflect Actual (`permitted project-scoped storage records`), Simulated (`isolated virtual lab state`), guest, and unavailable modes accurately. Verified in `e2e-phase12-visual-regression.mjs` (`GB-QA-027 PASS`). |
| `GB-QA-028` | P3 | OPEN (POLISH) | **FIXED AND VERIFIED** | Replaced tight `table-fixed` + `break-all` in `ActualProjectStoragePanel` with responsive stacked mobile cards (`< md`) and aligned CSS grid columns (`>= md`) using `[overflow-wrap:anywhere]`. Verified visually in `docs/qa/evidence/phase12/storage-lab-actual-390x844-dark.png` (`0px` overflow). |
| `GB-QA-029` | P3 | NEW (`VR-15` E2E) | **FIXED AND VERIFIED** | `detectVisualCaptureCapabilities()` returned `regionCaptureAvailable: true` whenever `globalThis.CropTarget` existed even when `getDisplayMedia` was unavailable, displaying `REGION CAPTURE` instead of `IMPORT ONLY`. Fixed to require `hasDisplayMedia`. Verified in `e2e-phase12-visual-regression.mjs` (`VR-15 PASS`). |

- Original 48-feature verification rate: **`44 / 48 = 91.7%`** (unchanged).
- Expanded 50-feature inventory (incl. `F-P12-01`, `F-P12-02`): **`45` verified working**, **`2` partially working** (`F-CORE-04`, `F-P12-01`), **`3` blocked**, **`0` broken** (`45 / 50 = 90.0%`).
- Recommendation: **`B. PHASE 12 PARTIALLY COMPLETE — ADDITIONAL WORK REQUIRED`** (interactive live `getDisplayMedia` consent `VR-03` and live auto-compare stream `VR-18` remain blocked in unattended headless Chromium).

---

## Phase 12-FOLLOWUP Remediation Update (2026-12-27)

Historical entries above are preserved verbatim. See [PHASE-12-FOLLOWUP-REPORT.md](PHASE-12-FOLLOWUP-REPORT.md), [PHASE-12-FOLLOWUP-RESULTS.json](PHASE-12-FOLLOWUP-RESULTS.json), and [PHASE-12-FEATURE-MATRIX-REVISED.md](PHASE-12-FEATURE-MATRIX-REVISED.md) for full evidence against build `2026-12-27T15:19:55.430Z` (starting HEAD `f6bf9d92`).

| ID | Severity | Previous Status | Phase 12-FOLLOWUP Status | Summary & Verification Evidence |
| --- | :---: | --- | --- | --- |
| `GB-QA-030` | P1 HIGH | NEW (Privacy Audit) | **FIXED AND VERIFIED** | `visualCaptureService.ts` silently fell back to unverified `display-media-cropped` when `cropTo` rejected (foreign tab/window) and failed open when `displaySurface` was undefined. Disabled fallback (fail-closed), enforced `window.isSecureContext`, `BrowserCaptureMediaStreamTrack.prototype.cropTo`/`restrictTo`, Element Capture + Region Capture ownership proof, per-tab CSPRNG Capture Handle (`setCaptureHandleConfig` / `getCaptureHandle` / `capturehandlechange`), and top-level `surfaceSwitching: 'exclude'` / `monitorTypeSurfaces: 'exclude'`. Verified in `phase12-followup-capture-tests.mjs` (`12/12 PASS`) and `e2e-phase12-visual-regression.mjs` (`VR-15B`, `VR-WRONG-SURFACE`, `VR-FAIL-CLOSED PASS`). |
| `GB-QA-031` | P2 MEDIUM | NEW (Architecture Audit) | **FIXED AND VERIFIED (AUTO) / MANUAL PENDING** | `VisualRegressionBoardModal` (`fixed inset-0 z-[10000]`) occluded `previewIframe` under `CropTarget` Region Capture. Added Element Capture (`RestrictionTarget.fromElement` + `isolate` stacking context on preview iframes) and temporary `visibility: hidden` modal hide hook for Region Capture frame grabs. Manual interactive live confirmation tracked under `VR-03`. |
| `GB-QA-032` | P2 MEDIUM | NEW (Architecture Audit) | **FIXED AND VERIFIED (AUTO) / MANUAL PENDING** | `WorkbenchLivePreview.tsx` `staticFallbackDoc` iframe lacked `onLoad={onIframeLoad}`, so `previewRevision` stayed `0` forever and auto-compare never fired on static HTML/CSS projects. Added `onLoad`/`onError`, fixed stale closures and epoch cancellation in `VisualRegressionBoardModal.tsx`, fixed `handleToggleAutoCompare` check on `autoStreamActive`, and added visible `LIVE CAPTURE ACTIVE` badge. Manual interactive confirmation tracked under `VR-18`. |
| `GB-QA-033` | P2 MEDIUM | NEW (Flake Root Cause) | **FIXED AND VERIFIED** | `VscSelect` (`src/components/ui/vscPrimitives.tsx`) read stale `highlightedIndex` React state inside `handleKeyDown`, causing rapid `ArrowDown` + `Enter` to commit index `0` (`All Languages`) and close the listbox (reproducing historical `qa-fix-05-verify.mjs` `history-language-filter` timeout). Fixed via `highlightedIndexRef` + deterministic `aria-expanded` / `aria-activedescendant` waits in `scripts/qa-fix-05-verify.mjs`. Verified **`3/3` consecutive PASS** (`36` matrix rows, `0` pageerrors each). |

- Original 48-feature verification rate: **`44 / 48 = 91.7%`** (unchanged).
- Expanded 50-feature inventory: **`45` verified working**, **`2` partially working** (`F-CORE-04`, `F-P12-01`), **`3` blocked**, **`0` broken** (`45 / 50 = 90.0%`).
- Recommendation: **`B. PHASE 12 IMPLEMENTATION VERIFIED WHERE POSSIBLE — MANUAL BROWSER ACCEPTANCE STILL REQUIRED`** (`scripts/manual-live-capture-qa.mjs`).





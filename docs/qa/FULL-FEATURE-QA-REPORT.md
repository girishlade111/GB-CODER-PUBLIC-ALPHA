# GB Coder — Comprehensive QA Audit Report

**Audit Date:** 2026-12-25  
**Auditor Role:** Principal QA Engineer, Senior Software Engineer, Browser Security Engineer, Release Auditor  
**Audit Type:** Full Functional, Integration, Security, Performance, E2E, and Regression Audit (No Feature Development / No Silent Fixes)

---

## 1. Executive Summary

- **Overall Application Health:** **Solid core architecture, targeted P1/P2 defects found.** All 14 Phase 01–11A automated unit/verify suites passed (107/107), 32/32 MR/auth/AI/template/git suites exited `0`, 23/23 valid core security/regression suites passed, fresh unified production build passed (`BUILD_EXIT=0`, `BUNDLE_EXIT=0`, `BUILD_AUDIT_EXIT=0`), and both root and marketing `npm audit` reported **0 vulnerabilities**. Real-browser inspection uncovered **3 P1 High defects**, **6 P2 Medium defects**, and **5 P3 Low defects** (0 P0 Critical).
- **Total Discovered Features:** 48 (46 implemented, 2 not implemented — Phase 11B `#91` and `#69`)
- **Fully Verified Features (`VERIFIED WORKING`):** 34
- **Partially Working Features (`PARTIALLY WORKING`):** 8
- **Broken Features (`BROKEN`):** 1 (`F-P11A-02` — Phase 11A `Prepare for Offline` Monaco false-positive)
- **Blocked From Verification (`BLOCKED FROM VERIFICATION`):** 3 (`F-CORE-13` Live BYOK AI inference; `F-CORE-14` Live Auth/Supabase/Cloud sync; `F-CORE-20` Live WebContainer multi-project dev-server boot/env injection)
- **Not Implemented (`NOT IMPLEMENTED`):** 2 (`F-P11B-01` #91 Disposable Guest Session; `F-P11B-02` #69 Browser Storage State Lab)
- **Key Findings:**
  - **P0 (Critical):** 0
  - **P1 (High):** 3 (`GB-QA-001` Phase 11A false-positive offline Monaco readiness; `GB-QA-002` DuckDB Parquet filename SQL injection; `GB-QA-003` `DatabaseManager` missing cross-project `projectId` checks on `rename/duplicate/delete/restoreSnapshot`)
  - **P2 (Medium):** 6 (`GB-QA-004` `PreviewSharePage` unescaped `</script>` inside `srcDoc`; `GB-QA-005` `PreviewSharePage` `?fork=` targets `/` instead of `/app/`; `GB-QA-006` `CodeHistoryPage` AI Operations tab hardcoded `selectionHistory={[]}`; `GB-QA-007` intermittent `Canceled` `pageerror` in `e2e-phase07c-advanced.mjs`; `GB-QA-008` `coep-resource-tests.mjs` false-pass on 0/0 + outdated `/` COEP assertion; `GB-QA-009` `openInCodePen`/`openInJsFiddle` omit secret detection)
  - **P3 (Low):** 5 (`GB-QA-010` `PRAGMA name(val)` read-only guard bypass; `GB-QA-011` `assertNoPrototypePollution` depth-20 stop + `atob` error; `GB-QA-012` `previewAuditBridge` missing `ev.source === window.parent`; `GB-QA-013` 390x844 mobile header/bottom-panel clipping; `GB-QA-014` a11y/native-select/eager-import/flaky-test debt)
- **Metrics:**
  - **Test Pass Rate** (`PASS / (PASS + FAIL)` across executed distinct test runs reported below): **96.2%** (`177 / 184` itemized suite/check assertions across Phase 01–11A unit/verify + Phase 01–11A E2E initial runs + live COEP + build audit; `coep-resource-tests.mjs` 5 fails + `e2e-phase07c` 1 fail + `e2e-phase11a` 1 fail counted strictly as FAIL)
  - **Test Execution Coverage** (`(PASS + FAIL) / applicable`): **97.9%** (`184 / 188` applicable tracked cases; 4 blocked/unrun live external cases)
  - **Feature Verification Rate** (`VERIFIED WORKING / implemented features`): **73.9%** (`34 / 46`)
  - *Note: Test pass rate and feature verification rate measure distinct properties and are never conflated.*
- **Final Recommendation:** **FIXES REQUIRED BEFORE NEXT FEATURE PHASE**

---

## 2. Repository Baseline

- **Branch:** `main` (ahead of `origin/main` by 29 commits)
- **Starting Commit:** `5924ac65` (`feat: add Playwright E2E verification script for Phase 11A storage and offline features`)
- **Working Tree Status at Start:** Clean (`nothing to commit, working tree clean`)
- **Completed / Implemented Phases Verified in Repo:**
  - Core/Original GB Coder + MR-00..MR-15.1 multi-runtime/template/auth/Git/BYOK foundations
  - Phase 01 (`#142`, `#143`, `#144`, `#145`): `1329764b`, `8883524a`, `0d612615`
  - Phase 02 (`#158`, `#132`, `#134`): `3e985fb0`, `60640349`, `970b79c4`, `0d612615`
  - Phase 03 (`#156`): `a1560574`, `bd6038f9`, `35d6bb79`
  - Phase 04 (`#148`): `a9444b26`
  - Phase 05 (`#162`): `38252127`
  - Phase 06 (`#107`, `#135`): `9f80a04a`, `f108927d`
  - Phase 07 / 07B / 07C (`#167`, `#129`): `31cbc170`, `efbc7dd2`, `0a1bfbef`, `1a972bbf`, `d92a0e65`, `a10db48f`
  - Phase 08 (`#164`): `2673b055`, `a894502e`, `b6d93e02`
  - Phase 09 (`#160`): `e57e46ff`, `a894502e`, `bb23fc46`, `b6d93e02`, `f16a0e36`
  - Phase 10 (`#154`): `39e06340`, `739ca678`
  - Phase 11A (`#58`, `#59`, remaining `#158`): `9fc30a3c`, `5924ac65`
- **Incomplete / Not Implemented Phases:**
  - Phase 11B (`#91` Disposable Guest Session, `#69` Browser Storage State Lab): **NOT IMPLEMENTED** (zero matches in `src/` and `docs/`).

---

## 3. Testing Methodology

- **OS:** Microsoft Windows NT 10.0.26340.0 (Windows 11)
- **Hardware:** Intel(R) Core(TM) i5-10200H CPU @ 2.40GHz, 7.84 GB RAM
- **Runtime / Package Manager:** Node.js `v26.4.0`, npm `11.17.0`
- **Browser Automation:** Playwright `1.62.0` / Chromium `151.0.7922.34`
- **Modes Tested:** Fresh unified production build (`npm run build`, served via `scripts/preview-combined.mjs` and `vite preview`), Node.js unit/integration suites (`node:test` + fake-indexeddb), real browser WASM DB smoke (`phase09-carryover-db-verify.mjs`), isolated browser contexts with zero real user data modified.
- **Environment Limitations:**
  - `gh` CLI blocked by TLS proxy certificate (`x509: certificate signed by unknown authority`); GitHub issue descriptions could not be fetched live. TLS was not bypassed.
  - Headless Chromium environment cannot complete full interactive OAuth, paid BYOK LLM inference, live Upstash Redis short-links, or guaranteed multi-project live WebContainer boot with external npm registry access.
  - `dist/` on disk prior to audit was stale (commit `88b3a5e9`, 2026-12-23); rebuilt cleanly from HEAD `5924ac65` before browser E2E testing.
  - Mid-audit server restart interrupted the first build attempt; rebuilt cleanly with exit `0`.

---

## 4. Complete Feature Inventory

See [FEATURE-TEST-MATRIX.md](FEATURE-TEST-MATRIX.md) and [FEATURE-TEST-MATRIX.json](FEATURE-TEST-MATRIX.json) for all 48 discovered features with IDs, issue mappings, phases, source files, entry points, automated/browser coverage, dependencies, and status.

---

## 5. Phase-wise Verification Matrix

| Phase | Issues | Expected Functionality | Automated Tests | Real Browser E2E | Assessment | Key Notes / Findings |
| --- | --- | --- | --- | --- | --- | --- |
| Phase 01 | #142, #143, #144, #145 | Code History resilience, pagination clamping, language filter, download filename normalization | 11/11 PASS | 6/6 PASS (`e2e-code-history.mjs`) | PARTIALLY WORKING | `App.tsx:3815` passes `selectionHistory={[]}` (`GB-QA-006`); modal a11y/native `<select>` (`GB-QA-014`) |
| Phase 02 | #158, #132, #134 | Offline indicator, SW prompt updates, `persist()` throttling, encrypted backup, compressed `z1.` share links | 10/10 PASS | 6/6 PASS (`e2e-phase02-offline.mjs`) | VERIFIED WORKING | `e2e-phase02-offline.mjs` seeds IDB directly; UI offline edit covered in Phase 03 E2E #3. `backupCrypto.ts` minor depth/atob hardening (`GB-QA-011`) |
| Phase 03 | #156 | Project Time Machine / Checkpoints, SHA-256 dedup, legacy migration, diff/cancel/restore, backup round-trip | 8/8 PASS | 5/5 PASS (`e2e-phase03-checkpoints.mjs`) | VERIFIED WORKING | Includes real offline UI edit + save + reload test. `SnapshotManagerModal` eagerly imported into `VSCodeMode` (`GB-QA-014`) |
| Phase 04 | #148 | Per-file Timeline, historical diff, single-file restore, conflict/isolation, interrupted journal recovery | 5/5 PASS | 8/8 PASS (`e2e-phase04-timeline.mjs`) | VERIFIED WORKING | `FileTimelinePanel` eagerly imported into `VSCodeMode` (`GB-QA-014`) |
| Phase 05 | #162 | Multi-device responsive live preview (up to 4 panels), rotation, zoom, token-scoped scroll sync | 4/4 PASS | 9/9 PASS (`e2e-phase05-responsive.mjs`) | VERIFIED WORKING | Zero cross-project leakage |
| Phase 06 | #107, #135 | Syntax-aware AST rewrite (JSX attr, identifier, import, structural search), pre-rewrite checkpoint, path normalization | 4/4 PASS | 6/6 PASS (`e2e-phase06-syntax.mjs`) | VERIFIED WORKING | Strict path traversal rejection verified |
| Phase 07/07B/07C | #167, #129 | Multi-project tabs, isolated Monaco URIs, cross-project search/copy, per-project env/creds, Close All, `Ctrl+Shift+E` resolution | 30/30 PASS (17+8+5) | 07: PASS, 07B: 4/4 PASS, 07C: Run 1 FAIL (`Canceled`), Run 2 5/5 PASS | PARTIALLY WORKING | Intermittent `Canceled` `pageerror` on Close All (`GB-QA-007`); live WebContainer multi-project execution blocked/env |
| Phase 08 | #164 | Website Quality Auditor (rendered DOM + source rules, contrast, history isolation, HTML/JSON export) | 5/5 PASS | 4/4 PASS (`e2e-phase08-audit.mjs`) | PARTIALLY WORKING | `externalLinkCheckOptIn` honestly disabled; `previewAuditBridge` missing `ev.source === window.parent` (`GB-QA-012`) |
| Phase 09 | #160 | Local Database Studio (SQLite WASM, PGlite, DuckDB), Monaco SQL editor, ER diagram, Table Builder, encrypted export | 7/7 PASS + 3/3 real-browser carry-over | 8/8 PASS (`e2e-phase09-database.mjs`) | PARTIALLY WORKING | DuckDB Parquet filename SQLi (`GB-QA-002`); missing cross-project `projectId` checks in `rename/duplicate/delete/restoreSnapshot` (`GB-QA-003`); `PRAGMA name(val)` guard bypass (`GB-QA-010`) |
| Phase 10 | #154 | Visual Source Editing & Live Element Inspector (ephemeral markers, surgical CSS/inline patch, diff modal, checkpoint) | 5/5 PASS | 9/9 PASS (`e2e-phase10-visual-edit.mjs`) | VERIFIED WORKING | Static HTML/CSS only (honestly labeled unsupported for React/Vue/WebContainer) |
| Phase 11A | #58, #59, #158 | Storage Footprint Explorer, safe cache cleanup preview, Offline Readiness Checker, explicit Prepare for Offline | 15/15 PASS | Run 1 FAIL (flaky `time-machine-modal`), Run 2 9/9 PASS + Custom Repro FAIL (`GB-QA-001`) | BROKEN (Prep) / VERIFIED (Explorer & Cleanup) | `Prepare for Offline -> Editor lazy chunks` falsely marks `Cached`/`READY` using `editor.api.js` only (`GB-QA-001`); `e2e-phase11a` offline step writes IDB directly |
| Phase 11B | #91, #69 | Disposable Guest Session, Browser Storage State Lab | N/A | N/A | NOT IMPLEMENTED | Zero implementation in `src/` or `docs/` |

---

## 6. Functional Testing Results

Every implemented feature category was exercised via existing unit/integration suites, Playwright E2E scripts, static source inspection, and targeted independent reproduction scripts:
- **Core Project Management, File Explorer, Monaco, Workspace State:** Passed `editor-persistence-tests.mjs` (40/40), `workspace-reliability-tests.mjs` (25/25), `workspace-coordination-tests.mjs` (13/13), `project-file-integrity-tests.mjs` (6/6), `project-flow-regression-tests.mjs` (18/18), `audit-autosave-concurrency.mjs` (5/5), `monaco-worker-tests.mjs` (15/15), `reload-recovery-tests.mjs` (20/20).
- **Backup & Restore:** Passed `backup-restore-tests.mjs` (40/40), Phase 02 encrypted backup E2E, Phase 03 checkpoint backup E2E.
- **Multi-Runtime / Compilers / Database / Git / AI / Templates:** Passed 32/32 suites in `task-145` (including `mr00`–`mr06`, `mr11`–`mr14`, `local-git-tests`, `git-remote-tests`, `auth-tests`, `phase5-auth-unit-tests`, `phase09`–`phase12`, `verify-phase2-workbench`, `verify-phase3a/b/c`, `verify-byok-provider-system`, `verify-multi-provider-ecosystem`, `verify-inception-provider`).
- **Code History (`CodeHistoryPage`):** Resilience, clamping, filtering, download filenames work; **AI Operations tab always empty** (`selectionHistory={[]}` in `src/App.tsx:3815`).
- **Storage & Offline (Phase 11A):** Storage Footprint Explorer is strictly read-only (zero `readwrite`/`versionchange`/`deleteDatabase` calls), deduplicates checkpoint blobs, protects SW shell and active runtimes, and executes confirmed single-entry cleanup accurately. **Offline Preparation for Monaco is broken** (`GB-QA-001`).

---

## 7. Integration Testing Results

- **Workflow A (Create/Open -> Edit -> Preview -> Checkpoint -> Mutate -> Restore -> Reload):** Covered across `e2e-phase03-checkpoints.mjs` (5/5), `e2e-phase04-timeline.mjs` (8/8), `e2e-phase10-visual-edit.mjs` (9/9), and `qa-independent-browser-audit.mjs` (IDE + Monaco + preview rendered `QA Perf`).
- **Workflow B (Multi-Project Isolation — Alpha & Beta):** Verified in `e2e-phase07-multi-project.mjs`, `e2e-phase07b-stabilization.mjs`, and `e2e-phase07c-advanced.mjs` (cross-project search, dirty buffer preservation, copy, env/cred isolation, Close All). One intermittent `Canceled` `pageerror` caught (`GB-QA-007`).
- **Workflow C (Offline Recovery):**
  - Warm offline after SW registration + full reload at `/app/`: verified in `e2e-phase02-offline.mjs` and `e2e-phase03-checkpoints.mjs` (UI edit + save + reload).
  - Warm offline after **only** running `Prepare for Offline -> Editor lazy chunks (Monaco)` and navigating to `/app/projects/<id>/ide`: **FAILED** (`GB-QA-001`) — renders 500 error boundary because `editor.main-*.js` and `monaco-react-*.js` are missing.
  - Cold offline (fresh context, offline before nav): **FAILED as expected** (`net::ERR_INTERNET_DISCONNECTED`).
- **Workflow D (Failure Recovery):** Verified via `workspace-reliability-tests.mjs` (quota/corrupted autosave retention), `e2e-code-history.mjs` (malformed JSON retention & quota write failure), `e2e-phase04-timeline.mjs` (interrupted restore journal banner & recovery), `e2e-phase03-checkpoints.mjs` (wrong passphrase rejection).
- **Workflow E (Disposable Guest to Permanent):** **NOT APPLICABLE** (`#91` not implemented).

---

## 8. Real Browser E2E Results

See [REGRESSION-TEST-REPORT.md](REGRESSION-TEST-REPORT.md) for full command outputs, timings, and run-by-run logs.
- **Evidence artifacts captured in `docs/qa/evidence/`:**
  - `qa-independent-browser-audit.json`
  - `qa-dashboard-1440-dark.png`, `qa-dashboard-768-dark.png`, `qa-dashboard-390-dark.png`
  - `qa-settings-1440.png`
  - `qa-ide-1440-dark.png`, `qa-ide-390-dark.png`
  - `qa-phase11a-offline-ide-attempt.png`
  - `qa-p11a-false-ready-edit.png`, `qa-p11a-offline-ide-broken.png`

---

## 9. Security Audit Results

- **Zero vulnerabilities** in `npm audit --json` (961 root deps) and `apps/marketing` (307 deps).
- **Verified strong controls:**
  - Zero `localStorage.clear()` calls in `src/`.
  - `caches.delete()` calls strictly scoped to GB Coder caches (`runtimeCacheManager.ts:326`, `chunkRecovery.ts:292`).
  - Zero `eval()`/`new Function()`/`child_process` inside `api/`.
  - Zero `dangerouslySetInnerHTML` in `src/components/` except static SVG map `ICON_PATHS[name]` in `StatusPage.tsx:21`.
  - All untrusted preview iframes enforce `sandbox="allow-scripts"` without `allow-same-origin`.
  - `crossOriginIsolated: true` and `SharedArrayBuffer` enabled on `/app/` and `/ide`, absent on `/` marketing (intentional).
  - Security test suites passed: `audit-api-byok-security.mjs` (10/10), `audit-sandbox-command-security.mjs` (3/3), `verify-byok-security-gate.mjs` (13/13), `phase1h-security-acceptance-tests.mjs` (21/21), `phase1h1-security-tests.mjs` (33/33), `phase5-security-hardening-tests.mjs` (23/23), `audit-phase00-security.mjs` (8/8).
- **Confirmed Security Findings:**
  - **`GB-QA-002` (P1 HIGH):** DuckDB Parquet import SQL injection (`src/services/database/databaseManager.ts:678` interpolates raw `fname` into `read_parquet('${fname}')` with `allowDestructive: true`; `duckdbAdapter.ts:247` does not reject `'`).
  - **`GB-QA-003` (P1 HIGH):** Missing cross-project `projectId` ownership checks in `DatabaseManager` methods `renameDatabase`, `duplicateDatabase`, `deleteDatabase`, and `restoreSnapshot` (`src/services/database/databaseManager.ts:293-347, 546-573`).
  - **`GB-QA-004` (P2 MEDIUM):** `PreviewSharePage.tsx:40, 82-83` embeds unescaped `JSON.stringify(javascript)` directly inside `<script>` in `srcDoc` (allows `</script>` breakout inside sandboxed iframe; parent stays isolated via `sandbox="allow-scripts"`).
  - **`GB-QA-009` (P2 MEDIUM):** `shareLinkService.ts:239-302` (`openInCodePen` / `openInJsFiddle`) skips `detectPotentialSecrets()`, unlike `buildShareLink` / `buildShareLinkAsync`.
  - **`GB-QA-010` (P3 LOW):** `src/services/database/manifest.ts:232` read-only SQL check misses SQLite `PRAGMA name(value)` mutating form.
  - **`GB-QA-011` (P3 LOW):** `src/services/backup/backupCrypto.ts:277` `assertNoPrototypePollution` stops recursing at `depth > 20`; `base64ToBytes` doesn't catch `atob` `DOMException`.
  - **`GB-QA-012` (P3 LOW):** `src/services/audit/previewAuditBridge.ts:60` probe does not check `ev.source === window.parent`.

---

## 10. Storage and Persistence Results

- `storageAccountingService.ts` and `offlineReadinessService.ts` verified strictly **read-only** (zero `readwrite`, `versionchange`, or `deleteDatabase` calls).
- Content-addressed checkpoint blob deduplication, cross-project isolation, and quota fallback all passed (`phase11a-storage-offline-tests.mjs` 15/15, `phase03-checkpoint-tests.mjs` 8/8, `phase04-timeline-tests.mjs` 5/5).
- Safe cache cleanup rejects unconfirmed, expired, tampered, protected-shell, and active-runtime entries (`B1`–`B4` PASS).
- `DatabasePersistenceStore` stores DBs strictly scoped by `projectId`, though `DatabaseManager` manager-layer ownership checks are incomplete (`GB-QA-003`).

---

## 11. Offline Testing Results

- **Warm Offline (SW registered + controlling + previously opened project/editor):** **PASS** (verified in `e2e-phase03-checkpoints.mjs` and `e2e-phase11a-storage-offline.mjs` Run 2).
- **Warm Offline (SW active + ONLY `Prepare for Offline -> Editor lazy chunks` run online, then open IDE offline):** **FAIL — `GB-QA-001`**. UI shows `Cached` badge after warming `editor.api.js`, but `monaco-react-*.js`, `editor.main-*.js`, and workers remain uncached; navigating to `/app/projects/p11a-repro/ide` renders the 500 error boundary.
- **Cold Offline (fresh browser state, no prior visit):** **UNAVAILABLE (expected)** (`net::ERR_INTERNET_DISCONNECTED at http://127.0.0.1:4275/app/`).
- **Network-always features (honestly disclosed):** WebContainer boot, npm installs, GitHub sync, uncached remote templates, BYOK AI APIs, optional Supabase cloud sync / Redis short-links.

---

## 12. Performance Measurements

Measured on Windows 11, Intel Core i5-10200H @ 2.40GHz, 7.84 GB RAM, Chromium `151.0.7922.34`, production build (`5924ac65`) served via `scripts/preview-combined.mjs`:
- **Unified Production Build:** `146,181 ms` (Astro 240 pages: `11.87s`; Vite IDE: `1m 32s`)
- **Initial Critical Path (`verify:bundle`):**
  - `index-rz_KEivh.js`: `321.6 kB` (`90.7 kB` gzip)
  - `react-core-BpVan9LY.js`: `243.9 kB` (`80.1 kB` gzip)
  - **Total JS:** `565.5 kB` (`170.8 kB` gzip) — **+45.2 kB raw / +13.1 kB gzip** vs pre-Phase-01 baseline (`520.3 kB` raw / `157.7 kB` gzip)
  - **Total CSS:** `185.5 kB` (`35.7 kB` gzip)
- **Top Largest Lazy Chunks (Vite build output, decimal kB):**
  - `editor.api-CldOlhWj.js`: `2,314.54 kB` (`599.71 kB` gzip)
  - `editor.main-DZIb2cQL.js`: `990.55 kB` (`248.21 kB` gzip)
  - `fullstackFeature-DzRLshXO.js`: `807.10 kB` (`206.01 kB` gzip) — eagerly imports `SnapshotManagerModal` (1202 lines) & `FileTimelinePanel` (405 lines)
  - `vue-compiler-DOfXletm.js`: `797.20 kB` (`248.76 kB` gzip)
  - `html.worker-Bvqy-fGp.js`: `671.74 kB`
- **Live Browser Timings:**
  - Dashboard `networkidle`: `6,348 ms` (`domContentLoaded`: `2,824 ms`, `loadEventEnd`: `5,831 ms`, HTML transfer: `10,147 B`)
  - First IDE + Monaco mount: `1,965 ms`
  - Database panel lazy open: `486 ms`
  - JS Heap after IDE load: `33.47 MB` used / `37.77 MB` total
- **Duplicate Monaco Check:** Not duplicated; `editor.main` imports `editor.api`. Two CSS files emitted (`editor-Ck81uxpO.css` 65.1 KB, `editor-BHu7tSW7.css` 62.8 KB — investigate CSS code split).

---

## 13. UI/UX and Accessibility Findings

- Zero horizontal overflow at `1440x900`, `1024x768`, `768x1024`, and `390x844` (Dashboard and IDE).
- **Zero emoji** in any Phase 01–11A UI components.
- **`GB-QA-013` (P3 LOW):** At `390x844` mobile viewport:
  - Dashboard header clips `LadeStack / GB` behind the `+ New` button (`qa-dashboard-390-dark.png`).
  - IDE bottom panel clips `OUTPUT` tab label (`OUTPU`) behind `+` and clips `Start WebContainer` banner text on the right (`qa-ide-390-dark.png`).
- **`GB-QA-014` (P3 LOW):**
  - `CodeHistoryPage.tsx` preview modals lack `Escape` handler, `role="dialog"`, `aria-modal="true"`, and close button `aria-label`.
  - `StorageAndOfflineModal.tsx` tabs lack `role="tablist"`, `role="tab"`, `aria-selected`.
  - 9 legacy native `<select>` elements remain (`CodeHistoryPage.tsx:298,316`, `SessionManager.tsx:305,516`, `SnippetManager.tsx:425,437,449`, `AiProviderSettingsModal.tsx:1997`, `OutputPanel.tsx:115`).

---

## 14. Automated Test Coverage Analysis

- **Strong coverage:** Unit tests across Phases 01–11A, backup/restore, security gates, path traversal, and real-browser SQLite/PGlite/DuckDB carry-over.
- **Test-suite defects identified:**
  1. `scripts/coep-resource-tests.mjs` catches `ERR_CONNECTION_REFUSED`, runs `0/0` tests, prints `"ALL 15 ... PASSED"`, and exits `0` (`GB-QA-008`).
  2. `scripts/coep-resource-tests.mjs` Tests 1, 3, 4, 13 still probe `/` (marketing site) instead of `/app/` or `/ide`.
  3. `scripts/e2e-phase02-offline.mjs` and `scripts/e2e-phase11a-storage-offline.mjs` step 8 mutate IndexedDB directly instead of editing/saving through the actual UI.
  4. `scripts/e2e-phase07c-advanced.mjs` exhibits intermittent `Canceled` `pageerror` (`GB-QA-007`).
  5. `scripts/e2e-phase11a-storage-offline.mjs` exhibited a flaky `time-machine-modal` timeout on Run 1 (passed Run 2).
  6. `scripts/phase1h-security-acceptance-tests.mjs` and template tests log non-fatal `TypeError: store.getAll is not a function` due to incomplete mock IDB store.

---

## 15. Build and Static Analysis Results

| Command | Exit Code | Result | Notes |
| --- | :---: | --- | --- |
| `npm run typecheck` | `0` | PASS | Clean |
| `npx tsc --noEmit -p tsconfig.node.json` | `0` | PASS | Clean |
| `npm run lint` | `0` | PASS | `0 errors, 132 warnings` |
| `npm run verify:deploy` | `0` | PASS | 7/12 functions, 11 rewrites, 7 COOP/COEP rules |
| `git diff --check` | `0` | PASS | Clean |
| `npm audit --json` | `0` | PASS | 0 vulnerabilities (961 deps) |
| `npm --prefix apps/marketing audit --json` | `0` | PASS | 0 vulnerabilities (307 deps) |
| `NODE_ENV=production npm run build` | `0` | PASS | `146,181 ms`; >500 kB chunk warning |
| `npm run verify:bundle` | `0` | PASS | `565.5 kB` JS (`170.8 kB` gzip), `185.5 kB` CSS |
| `npm run audit:build-output` | `0` | PASS | `15/15` checks passed |

---

## 16. Complete Bug Register

See [BUG-REGISTER.md](BUG-REGISTER.md) for full reproduction steps, evidence, root causes, and recommended regression tests for `GB-QA-001` through `GB-QA-014`.

---

## 17. Confirmed Regression Findings

- Initial JS bundle grew **+45.2 kB raw / +13.1 kB gzip** vs pre-Phase-01 audit (`520.3 kB` -> `565.5 kB`).
- `e2e-phase07c-advanced.mjs` intermittent unhandled `Canceled` `pageerror` during Close All Projects (`GB-QA-007`).
- `scripts/coep-resource-tests.mjs` outdated post-Phase-1 route assumptions (`/` vs `/app/`) + silent false-pass (`GB-QA-008`).

---

## 18. Previously Deferred or Incomplete Features

- **Phase 11B — `#91` Disposable Guest Session:** NOT IMPLEMENTED.
- **Phase 11B — `#69` Browser Storage State Lab:** NOT IMPLEMENTED.
- **Cross-project semantic symbol navigation (`#167`):** Unsupported by design (file/line/column navigation implemented).
- **True WebContainer runtime suspend/resume (`#167`):** Unsupported by browser/WebContainer API (honest stop-and-restart policy used).
- **Engine-level read-only SQL privileges (`#63`):** Deferred; client-side syntactic guard only.
- **External link HTTP checking in Website Quality Auditor (`#164`):** Disabled (`externalLinkCheckOptIn: false`).
- **Cloud sync & conflict resolution:** Not implemented.

---

## 19. Environmental and Verification Limitations

- `gh` CLI blocked by TLS proxy certificate (`x509: certificate signed by unknown authority`).
- Live WebContainer multi-project dev-server boot & env injection not executable with guaranteed registry connectivity in headless test environment.
- Live paid BYOK AI inference, GitHub OAuth private writes, Supabase cross-tenant RLS, and Upstash Redis live share creation skipped (no production credentials used).
- Firefox and WebKit / Safari not tested on this Windows host.

---

## 20. Recommended Fixes

See [FIX-PRIORITY-ROADMAP.md](FIX-PRIORITY-ROADMAP.md) (`QA-FIX-01` through `QA-FIX-06`).

---

## 21. Final Application Health Assessment

GB Coder has strong core engineering, strict preview sandboxing, zero dependency vulnerabilities, clean TypeScript/build pipelines, and verified multi-phase functionality across storage, checkpoints, timeline, responsive preview, AST rewrite, multi-project isolation, Website Quality Auditor, Database Studio, and Visual Source Editing. However, **3 P1 High defects** (one broken user-facing offline readiness promise and two database-layer security/isolation bugs) plus **6 P2 Medium defects** should be remediated before starting Phase 11B or Phase 12.

---

## 22. Release and Development Recommendation

**FIXES REQUIRED BEFORE NEXT FEATURE PHASE**

Rationale: `GB-QA-001` (broken `Prepare for Offline -> Editor` claiming `Cached`/`READY` while failing offline with a 500 screen), `GB-QA-002` (DuckDB Parquet filename SQL injection), and `GB-QA-003` (missing cross-project `projectId` checks in `DatabaseManager`) are concrete P1 issues directly affecting security, project isolation, and offline reliability guarantees. Address `QA-FIX-01` and `QA-FIX-02` before building Phase 11B or Phase 12.

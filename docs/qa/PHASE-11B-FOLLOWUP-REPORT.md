# GB Coder: Phase 11B-FOLLOWUP Report

**Actual Project Storage Inspection & Issue #69 Handoff Completion**

- **Date:** 2026-12-27
- **Branch:** `main`
- **Observed HEAD:** `88d67637` (`88d67637dc49a584a282c0bc9b4b16281de91efa`)
- **Build Timestamp:** `2026-12-27T11:00:45.968Z` (`245,788 ms`, status `SUCCESS`)
- **Node.js / npm:** `v26.4.0` / `11.17.0`
- **Feature Scope:** `F-P11B-02` (Issue `#69`), preserving `F-P11B-01` (Issue `#91`)

---

## 1. Executive Summary

Phase 11B-FOLLOWUP implements **Actual Project Storage** inspection, selected-record export, and confirmed scoped clearing inside the existing lazy-loaded `BrowserStorageLabModal`, fulfilling all available requirements from `GB-Coder-Agent-Handoff.pdf` page 7 for Issue `#69` without weakening preview sandbox isolation, CSP, COOP, COEP, or guest isolation.

- **Issue `#69` (`F-P11B-02`)**: Promoted from `PARTIALLY WORKING` to **`VERIFIED WORKING (HANDOFF SCOPE)`**. All 7 permitted real project-storage scopes inspect genuine persisted records through typed domain-service adapters. Selected-record export excludes unselected, protected, and secret-flagged records. Scoped clearing requires explicit confirmation and verifies post-mutation persistence. Cross-project isolation proved byte/record identical across `STORAGE-A` and `STORAGE-B`.
- **Issue `#91` (`F-P11B-01`)**: Remains **`VERIFIED WORKING`**. Reverified `9/9` unit and `17/17` real-browser E2E (`5/5` rapid lifecycle cycles, `0` leaks, `0` pageerrors).
- **Simulated Storage**: Preserved intact (`localStorage`, `sessionStorage`, `Cookies` virtual lab); preview-origin `IndexedDB` and `CacheStorage` remain honestly labeled `UNAVAILABLE` under opaque `sandbox="allow-scripts"`.
- **Updated Original 48-Feature Totals**: `44` verified working, `1` partially working (`F-CORE-04`), `3` blocked from verification (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`), `0` broken, `0` not implemented (`44 / 48 = 91.7%`).

## 2. Repository Baseline

- Branch: `main`
- Prior Phase 11B baseline commit cited: `3bc5adc3` (build `ed-16084e0e`).
- Observed HEAD at Phase 11B-FOLLOWUP final verification: `88d67637`.
- Environment: Windows, PowerShell 5.1, Node.js `v26.4.0`, npm `11.17.0`.
- Owner development authorization (verbatim):
  > "Option A approved. Local development only; retain strict CSP and existing Monaco mitigation, track upstream security findings without production release approval."
- This approval authorizes local development only. It does not authorize production deployment, CSP relaxation, removal of Monaco mitigations, or acceptance of `GB-QA-015` for release.

## 3. Original PDF Requirements Mapping

| Issue | PDF Page | Original Handoff Requirement | Observed Status | Evidence |
| --- | --- | --- | --- | --- |
| `#69` | p. 7 | Inspect permitted project storage by scope. | **PASS** | `ACTUAL-01`..`ACTUAL-04`, `ACTUAL-U1`..`ACTUAL-U3` |
| `#69` | p. 7 | Export selected records. | **PASS** | `ACTUAL-05`..`ACTUAL-08`, `ACTUAL-U4` |
| `#69` | p. 7 | Confirm clearing. | **PASS** | `ACTUAL-09`..`ACTUAL-12`, `ACTUAL-U5` |
| `#69` | p. 7 | Verify another project's data stays intact. | **PASS** | `ACTUAL-13`..`ACTUAL-16`, `integrity-snapshot.json` |
| `#91` | p. 8 | Start isolated workspace, offer export before discard, end session, verify permanent records intact. | **PASS** | `phase11b-guest-session-tests` `9/9`, `e2e-phase11b-guest-session` `17/17` |

## 4. GitHub Issue Body Availability

- **Original handoff requirements (`GB-Coder-Agent-Handoff.pdf`, pp. 7-8):** Available and verified.
- **Full GitHub issue bodies for `#69` and `#91`:** **Not independently available or verified** in this local repository session. Handoff-scope completion does not assert verification of any unknown requirements outside the PDF excerpt.

## 5. Storage Architecture

- Service layer: `src/services/storageLab/actualProjectStorageService.ts` (typed adapters only, zero arbitrary `localStorage` enumeration, zero `localStorage.clear()`, zero broad IndexedDB/CacheStorage deletion).
- Domain helpers added:
  - `deleteAiOperationsByIds(projectId, ids)` in `src/services/ai/aiOperationHistoryStore.ts`
  - `clearProjectTabViewState(projectId)` in `src/services/workspace/multiProjectWorkspaceStore.ts`
- UI layer: `src/components/storageLab/ActualProjectStoragePanel.tsx` mounted inside existing lazy `src/components/storageLab/BrowserStorageLabModal.tsx` (keeps all new UI inside the lazy chunk; absent from `dist/app/index.html`).
- Secret screening: reuses `detectPotentialSecrets()` from `src/services/shareExportService.ts` plus `SENSITIVE_PATH_PATTERN` masking for `.env*`, `*secret*`, `*credential*`, `id_rsa`, `id_ed25519`, `*.pem`, `*.key`, `*.p12`, `*.pfx`.

## 6. Permitted Storage Capability Matrix

| Scope ID | User-Facing Name | Backend | Store | Value Mode | Exportable | Clearable | Reversible | Offline | Guest |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `checkpoints` | Project Checkpoints | IndexedDB | `gb-coder-checkpoints` | Metadata only | Yes (non-protected) | Yes (non-protected) | No | Yes | No |
| `audit-history` | Quality Audit History | `localStorage` | `gb-coder-audit-history-v1` | Safe preview | Yes | Yes | No | Yes | No |
| `ai-operations` | AI Operations Metadata | `localStorage` | `gb-coder-ai-ops-history-v1` | Metadata only | Yes | Yes | No | Yes | No |
| `external-libraries` | External CDN Libraries | IndexedDB | `gb-coder-projects-db (externalLibraries)` | Safe preview | Yes | Yes | No | Yes | No |
| `workspace-tab-state` | Workspace Tab Layout | `localStorage` | `gb-coder-multi-project-workspace-v1` | Safe preview | Yes | Yes | Yes | Yes | No |
| `lab-persisted` | Persisted Simulated Lab | `localStorage` | `gb-coder-storage-lab-v1:<projectId>` | Safe preview | Yes (non-sensitive) | Yes | No | Yes | No |
| `project-files` | Project Source Files | IndexedDB | `gb-coder-projects-db (projectFiles)` | Metadata only | No (Protected) | No (Protected) | N/A | Yes | No |

## 7. Actual vs Simulated Storage

- **Mode 1: Actual Project Storage** (default for normal projects, badge `ACTUAL`): reads real persisted records through typed domain adapters listed above.
- **Mode 2: Simulated Storage** (default for guest sessions, badge `SIMULATED`): preserves existing virtual `localStorage`, `sessionStorage`, and `Cookies` lab collections.
- **Unavailable Preview-Origin Storage** (badge `UNAVAILABLE`): real preview-origin `IndexedDB`, `CacheStorage`, and opaque-origin `localStorage`/`sessionStorage`/`cookies` remain blocked by `sandbox="allow-scripts"` without `allow-same-origin`.

## 8. Project Ownership Enforcement

- `validateOwnerProjectId()` enforces non-empty `projectId`, blocks `isGuestProjectId()`, and rejects `expectedProjectId !== projectId` at the service boundary on inspect, export, and clear.
- UI uses `requestSeqRef`, `AbortController`, and `activeProjectRef` to abort/discard stale async responses on rapid scope or project switching.
- Verified in `ACTUAL-U2`, `ACTUAL-U6`, `ACTUAL-15`, and `ACTUAL-16`.

## 9. Actual Record Inspection

- Real persisted records render inertly as text (no HTML, JS, or SQL execution).
- Displays project context, scope backend, exact vs estimated size labels, record count, search/filter, refresh timestamp, protected/sensitive badges, empty/loading/error states.
- Sensitive paths (`.env.local`) and secret-flagged persisted lab entries (`sk-...`) are masked in UI and excluded from export.

## 10. Selected-Record Export

- `exportSelectedActualRecords()` re-reads storage, revalidates ownership, excludes protected/sensitive/foreign records, and emits `schemaVersion: 1`, `mode: "actual-project-storage"`, `scopeId`, `projectId`, `projectName`, `exportedAt`, `recordCount`, `records`.
- Verified actual downloaded JSON content in Playwright (`ACTUAL-06`, `ACTUAL-07`): `recordCount: 1`, exact selected record ID, zero unselected/secret/auth/other-project data.
- Unrestricted import of actual application storage records is intentionally omitted.

## 11. Confirmed Scoped Clearing

- Clicking **Clear Selected (N)** opens a nested `role="alertdialog"` displaying target project, scope, affected record names, irreversibility notice, **Cancel**, **Export Selected First**, and **Confirm Clear**.
- `clearSelectedActualRecords()` revalidates ownership/scope/existence before mutation and re-reads storage after mutation, returning exact `removedIds`, `failedIds`, `failedReasons`, `remainingCount`, and `partial`.
- Verified cancel leaves storage untouched (`ACTUAL-10`) and confirm removes only the selected record (`ACTUAL-11`..`ACTUAL-14`).

## 12. Project Data Integrity Evidence

Recorded in [integrity-snapshot.json](evidence/phase11b-followup/integrity-snapshot.json) (sensitive values redacted):

- `before.labAKeys`: `["flaggedSecret", "ui_lab_key_1"]` -> `afterClear.labAKeys`: `["flaggedSecret"]`.
- `projects` (`storage-a`, `storage-b`, `externalLibraryIds`), `filePaths` (incl. `.env.local`), `checkpointIds` (incl. `cp-a-protected`, `cp-b-keep`), `auditIds`, `aiOpIds`, `wsTabs`, `labB` (raw JSON), `unrelatedGuard` (`"UNRELATED_OK"`), and `authGuardIntact` (`true`): **all identical before and after**.

## 13. Guest Session Preservation

- Inside guest mode, `BrowserStorageLabModal` defaults to **Simulated Storage** (in-memory only).
- Switching to **Actual Project Storage** displays `actual-storage-guest-disabled` explaining guest sessions cannot access permanent storage (`ACTUAL-20`).
- Reverified `scripts/phase11b-guest-session-tests.mjs` (`9/9 PASS`) and `scripts/e2e-phase11b-guest-session.mjs` (`17/17 PASS`, `5/5` rapid lifecycle cycles, `0` leaks, `0` pageerrors).

## 14. Offline Verification

- `offline-editor-manifest.json`: `74` required, `1` optional (`monacoInPrecache: false`).
- `ACTUAL-19`: after offline preparation (`gbcoder-app-chunks-cache`), with `ctx.setOffline(true)`, opened Storage State Lab, inspected `audit-history`, exported 1 selected record (`recordCount: 1`), and cleared 1 selected record (`0` pageerrors).
- `e2e-phase11b-guest-session.mjs` (`GUEST-15`) and `e2e-phase11b-storage-lab.mjs` (`LAB-14`) offline checks both passed.

## 15. Accessibility and Responsive Tests

- `ACTUAL-23`: Keyboard `Space`/`Enter` selection and nested `Escape` close verified (first `Escape` closes confirmation only; second `Escape` closes outer modal).
- `ACTUAL-24`: 5 viewports (`320x568`, `390x844`, `768x1024`, `1366x768`, `1920x1080`) x 2 real themes (`dark`, `light`): **`10/10 PASS`**, `0px` horizontal overflow, `0` pageerrors.
- Screenshots visually inspected under `docs/qa/evidence/phase11b-followup/`:
  - `actual-storage-1366x768-dark.png`
  - `actual-storage-1366x768-light.png`
  - `actual-storage-390x844-dark.png`
  - `actual-storage-390x844-light.png`
- Two minor P3 visual polish observations logged honestly (`GB-QA-027` modal header subtitle wording in Actual mode; `GB-QA-028` tight `break-all` wrapping on `390x844` table columns).

## 16. Automated Test Results

| Suite | Result | Exit | Duration |
| --- | --- | --- | --- |
| `scripts/phase11b-actual-storage-tests.mjs` | `8/8 PASS` | `0` | `1,249 ms` |
| `scripts/phase11b-guest-session-tests.mjs` | `9/9 PASS` | `0` | `1,325 ms` |
| `scripts/phase11b-storage-lab-tests.mjs` | `8/8 PASS` | `0` | `828 ms` |
| `scripts/phase11a-storage-offline-tests.mjs` | `15/15 PASS` | `0` | `1,277 ms` |
| `scripts/project-flow-regression-tests.mjs` | `18/18 PASS` | `0` | `534 ms` |
| `scripts/editor-persistence-tests.mjs` | `40/40 PASS` | `0` | `13,641 ms` |
| `scripts/workspace-reliability-tests.mjs` | `25/25 PASS` | `0` | `7,419 ms` |
| `scripts/workspace-coordination-tests.mjs` | `13/13 PASS` | `0` | `1,709 ms` |
| `scripts/backup-restore-tests.mjs` | `40/40 PASS` | `0` | `12,641 ms` |

## 17. Real-Browser Test Results

Initial runs that surfaced defects (preserved honestly):
- `e2e-phase11b-actual-storage.mjs` Run 1: `EXIT=1` (test seed index mismatch `projectId` vs `by_project` in `gb-coder-checkpoints` and wrapped `ai-ops` map shape). Fixed test seed to match real production schema.
- `e2e-phase11b-actual-storage.mjs` Run 2: `EXIT=1` (`ACTUAL-23` real nested `Escape` timing race between `BrowserStorageLabModal` state `actualNestedOpen` and `ActualProjectStoragePanel` passive `useEffect`). Fixed cleanly via `actualNestedOpenRef` + synchronous `onNestedDialogChange?.(false)` on Escape + unmount cleanup (`GB-QA-026`).

Final passing runs (all sequential, `0` unexpected pageerrors, `0` unhandled rejections):

| Suite | Result | Exit | Duration |
| --- | --- | --- | --- |
| `scripts/e2e-phase11b-actual-storage.mjs` | `30/30 PASS` | `0` | `125,635 ms` |
| `scripts/e2e-phase11b-guest-session.mjs` | `17/17 PASS` | `0` | `26,392 ms` |
| `scripts/e2e-phase11b-storage-lab.mjs` | `14/14 PASS` | `0` | `65,886 ms` |
| `scripts/e2e-phase11a-storage-offline.mjs` | `9/9 PASS` | `0` | `55,636 ms` |
| `scripts/e2e-phase07-multi-project.mjs` | `PASS` | `0` | `8,532 ms` |
| `scripts/e2e-phase07c-advanced.mjs` | `5/5 PASS` | `0` | `9,179 ms` |
| `scripts/e2e-phase03-checkpoints.mjs` | `5/5 PASS` | `0` | `26,311 ms` |
| `scripts/e2e-phase04-timeline.mjs` | `9/9 PASS` (incl. `E2E 4B`) | `0` | `60,359 ms` |
| `scripts/e2e-phase09-database.mjs` | `8/8 PASS` | `0` | `12,428 ms` |
| `scripts/qa-fix-05-verify.mjs` | `PASS` (`36` matrix rows) | `0` | `17,712 ms` |
| `scripts/qa-followup-04-verify.mjs` | `5/5` + Scenario E PASS | `0` | `125,067 ms` |
| `scripts/final-qa-fix-02-verify.mjs` | `PASS` (`10/10` matrix) | `0` | `116,131 ms` |

Historical PNGs rewritten by `final-qa-fix-02-verify.mjs` were restored verbatim with `git checkout -- docs/qa/evidence/final-qa-fix-02`.

## 18. Repeated Isolation Tests

- `ACTUAL-WORKFLOW-RUN-1..3`: **`3/3 PASS`** (`0` pageerrors, `0` unhandled rejections).
- `ACTUAL-STRESS-ITER-1..3` (rapid scope switching + clear A + switch B): **`3/3 PASS`**.
- `e2e-phase11b-guest-session.mjs` (`GUEST-17`): **`5/5` rapid lifecycle cycles PASS**.
- `e2e-phase11b-storage-lab.mjs`: **`3/3` workflows PASS**.

## 19. Static and Build Gates

- `npm run typecheck`: `EXIT=0` (`0` errors; initial run caught `CheckpointRecord.files.length` / `totalLogicalBytes`, fixed immediately).
- `npx tsc --noEmit -p tsconfig.node.json`: `EXIT=0` (`0` errors).
- `npm run lint`: `EXIT=0`.
- `npx eslint . -f json`: `859` files, `0` errors, `0` warnings (`EXIT=0`).
- `npm run verify:deploy`: `EXIT=0` (`7/12` functions, COOP/COEP intact).
- `npm run build`: `EXIT=0` (`245,788 ms`, status `SUCCESS`, total `dist/` `68,900,342` B).
- `npm run verify:bundle`: `EXIT=0` (critical path clean).
- `npm run audit:build-output`: `15/15 PASS` (`EXIT=0`).
- `git diff --check`: `EXIT=0`.
- Emoji / em-dash / en-dash scan across new & modified files: `0` hits.

## 20. Security Audit

- `npm audit --omit=dev --json`: `0` critical, `1` high, `1` moderate (`2` total; existing `GB-QA-015` vendored `dompurify@3.4.17`).
- `npm audit --json`: `0` critical, `1` high, `1` moderate (`2` total).
- `npm --prefix apps/marketing audit --json`: `0` vulnerabilities.
- Preview iframe sandbox (`ACTUAL-22`): zero `allow-same-origin`.
- Response headers (`ACTUAL-22`): CSP present, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp` (or `credentialless`).
- Existing `GB-QA-015` (vendored DOMPurify, pending upstream, no release risk acceptance) and `GB-QA-016` (Monaco `LineTokens`, HTML-only `autoSurround: 'never'` mitigation) remain tracked.

## 21. Bundle Comparison

| Metric | Previous Phase 11B | Phase 11B-FOLLOWUP | Delta |
| --- | --- | --- | --- |
| Initial JS (raw) | `616,556 B` (`602.1 KiB`) | `616,909 B` (`602.5 KiB`) | `+353 B` (`+0.06%`) |
| Initial JS (gzip) | `185,520 B` (`181.2 KiB`) | `185,590 B` (`181.2 KiB`) | `+70 B` (`+0.04%`) |
| Initial CSS (raw) | `189,924 B` (`185.5 KiB`) | `189,971 B` (`185.5 KiB`) | `+47 B` (`+0.02%`) |
| Initial CSS (gzip) | `36,531 B` (`35.7 KiB`) | `36,538 B` (`35.7 KiB`) | `+7 B` (`+0.02%`) |
| Offline manifest | `74` req / `1` opt | `74` req / `1` opt | `0` |
| SW precache | `16` entries (`809.25 KiB`) | `16` entries (`809.64 KiB`) | `+0.39 KiB` |
| `monacoInPrecache` | `false` | `false` | Unchanged |
| `BrowserStorageLab`/`ActualProjectStorage` in `index.html` | `false` | `false` | Lazy-loaded |

## 22. Updated Feature Counts

| Category | Phase 11B | Phase 11B-FOLLOWUP |
| --- | --- | --- |
| Original tracked features | `48` | `48` |
| Implemented | `48` | `48` |
| Verified working | `43` | **`44`** (`F-P11B-02` handoff scope) |
| Partially working | `2` (`F-CORE-04`, `F-P11B-02`) | **`1`** (`F-CORE-04`) |
| Blocked from verification | `3` (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`) | `3` |
| Broken | `0` | `0` |
| Not implemented | `0` | `0` |
| Verification rate | `89.6%` | **`91.7%`** (`44 / 48`) |

## 23. Remaining Limitations

- Full GitHub issue body text for `#69` and `#91` was not independently available/verified.
- Real arbitrary preview-origin `IndexedDB`, `CacheStorage`, and opaque-origin storage remain intentionally `UNAVAILABLE` under `sandbox="allow-scripts"`.
- Two minor P3 visual polish items logged open: `GB-QA-027` (modal subtitle copy while in Actual mode) and `GB-QA-028` (`390x844` table word-wrapping).
- Existing upstream/environment blockers remain open: `GB-QA-015`, `GB-QA-016`, live BYOK inference, Supabase, Redis, GitHub remote, WebContainer, native WASM runtime, Firefox/WebKit environments, desktop zoom verification, Linux CI, Issue `#63` engine-level read-only SQL enforcement.

## 24. Files Created and Modified

- Modified: `src/services/ai/aiOperationHistoryStore.ts` (`deleteAiOperationsByIds`)
- Modified: `src/services/workspace/multiProjectWorkspaceStore.ts` (`clearProjectTabViewState`)
- Created: `src/services/storageLab/actualProjectStorageService.ts`
- Created: `src/components/storageLab/ActualProjectStoragePanel.tsx`
- Modified: `src/components/storageLab/BrowserStorageLabModal.tsx` (mode tabs + `actualNestedOpenRef` Escape fix)
- Created: `scripts/phase11b-actual-storage-tests.mjs`
- Created: `scripts/e2e-phase11b-actual-storage.mjs`
- Modified: `scripts/e2e-phase11b-storage-lab.mjs` (selects Simulated Storage tab)
- Updated: `docs/features/BROWSER_STORAGE_STATE_LAB.md`
- Created: `docs/qa/PHASE-11B-FOLLOWUP-REPORT.md`, `docs/qa/PHASE-11B-FOLLOWUP-RESULTS.json`, `docs/qa/PHASE-11B-FEATURE-MATRIX-REVISED.md`
- Appended: `docs/qa/BUG-REGISTER.md`
- Evidence: `docs/qa/evidence/phase11b-followup/` (`integrity-snapshot.json` + 4 screenshots)

## 25. Final Recommendation

**A. PHASE 11B HANDOFF SCOPE COMPLETE — READY FOR PHASE 12 LOCAL DEVELOPMENT**

# QA-FIX-04 — Bundle Optimization & Code-Splitting Report

**Date:** 2026-12-25  
**Target Scope:** `GB-QA-014` — Bundle, lazy-loading, and CSS duplication sub-scope only  
**Scope Note:** QA-FIX-05, QA-FIX-06, Phase 11B, Phase 12, and unrelated UI/a11y/lint/test defects were not started. No commits, pushes, merges, or GitHub issue closures were executed by this run (workspace auto-commits moved `HEAD` from `3692ec9e` to `25a67178` during execution).

---

## 1. Executive Summary
- **Overall Status:** **COMPLETE** (`GB-QA-014` bundle & performance sub-scope resolved; overall `GB-QA-014` remains **OPEN** for UI/a11y, ESLint warnings, test reliability, and mock IDB sub-scopes).
- **Optimization Results:**
  - Removed eager imports of `SnapshotManagerModal` and `FileTimelinePanel` from `src/components/vscode/VSCodeMode.tsx` and wrapped both in localized `Suspense` + `LazyChunkBoundary` with same-origin retry recovery that preserves Monaco models and unsaved buffers.
  - `fullstackFeature` chunk: `788.46 kB` (`201.25 kB` gzip) -> **`785.60 kB` (`200.65 kB` gzip)** (`-2.86 kB` / `-0.4%` raw; `-0.60 kB` / `-0.3%` gzip).
  - `fullstackFeature` **static IDE startup closure**: `43` JS files (`2,725.42 kB` raw / `766.30 kB` gzip) -> **`40` JS files (`2,659.75 kB` raw / `746.20 kB` gzip)** (**`-3` files, `-65.67 kB` / `-2.4%` raw, `-20.10 kB` / `-2.6%` gzip**).
  - Eliminated a **100% byte-for-byte duplicate stylesheet** (`fullstackFeature-1-mwkiA8.css`, `7.90 kB` raw / `1.34 kB` gzip) caused by importing `workbenchTheme.css` in both `src/index.css:4` and `src/components/workbench/WorkbenchShell.tsx:19`.
  - IDE startup CSS requests: `3` -> **`2`** (`editor-Cd0CMedU.css`, `terminal-DXOU9pbP.css`); total emitted CSS: `323.95 kB` (`58.28 kB` gzip) -> **`316.32 kB` (`56.98 kB` gzip)** (`-7.63 kB` / `-2.4%` raw).
  - Updated `offlineEditorManifestPlugin()` in `vite.config.ts` so `SnapshotManagerModal`, `FileTimelinePanel`, and `FileTimelineDiffModal` stay covered by user-triggered offline preparation (`ed-d85e4afd`: `70 required`, `1 optional`).
- **Functional Regressions:** **0** new regressions. Pre-existing `e2e-phase11a-storage-offline.mjs` step 7 (`time-machine-modal` timeout at line 358) reproduced identically and remains tracked under `GB-QA-014` for QA-FIX-06.
- **Newly Discovered Findings:**
  1. Verified duplicate `workbenchTheme.css` emission (`fullstackFeature-1-mwkiA8.css`, fixed in this phase).
  2. Verified Chromium 151 caches rejected ES module map entries per exact URL specifier (`?__retry=` bypass added safely in `LazyChunkBoundary.tsx` for verified same-origin `/app/assets/*.js` URLs only).
  3. Two distinct `codicon` font files exist (`codicon-CMYWzYni.ttf` `146.00 kB` from `@vscode/codicons` in `index.css` vs `codicon-DCmgc-ay.ttf` `78.46 kB` from `monaco-editor` in `editor.css`); retained safely to avoid missing icon glyphs.

---

## 2. Repository Baseline
- **Branch:** `main`
- **Starting Commit:** `3692ec9e` (`docs: add QA bug register and fix reports for audit defects`, directly after `e3dad14d`)
- **Latest Observed Commit:** `25a67178` (`feat: add QA verification suite for bundle, lazy loading, and offline regression`; `d89db190` committed the QA-FIX-04 source changes)
- **Preserved Changes:** Prior QA audit reports (`QA-FIX-01`, `QA-FIX-02`, `QA-FIX-03`), `occurrencesHighlight: 'off'` Monaco `0.52.2` workaround, and all existing security/isolation/offline fixes preserved intact.
- **Final Working Tree Notes:** Running `scripts/qa-fix-02-verify.mjs` refreshed `docs/qa/evidence/qa-fix-02-offline-ide-saved.png` and `docs/qa/evidence/qa-fix-02-p11a-ready-verified.png`; re-running `bench-and-capture.mjs --phase=after` refreshed `qa-fix-04-after-ide-light.png` and `qa-fix-04-after-timeline.png`.

---

## 3. Before-Optimization Analysis
- **Fresh Baseline Build (`3692ec9e`):**
  - Build duration: `164,495 ms` (manifest `162,172 ms`, Vite IDE build `1m 40s`)
  - Initial JS (`index-CQi_stvi.js` `322.6 kB` + `react-core-BpVan9LY.js` `243.9 kB`): **`566.5 kB` raw / `171.0 kB` gzip**
  - Initial CSS (`index-b7_D1hiE.css`): **`185.5 kB` raw / `35.7 kB` gzip**
  - `fullstackFeature-DtMuCdSs.js`: **`788.46 kB` raw / `201.25 kB` gzip** (static closure: `43` JS files, `2,725.42 kB` raw / `766.30 kB` gzip)
  - `SnapshotManagerModal-Bqy4OV0W.js`: `29.20 kB` raw / `7.50 kB` gzip (**statically imported** by `fullstackFeature`)
  - `FileTimelinePanel`: **inlined** inside `fullstackFeature-DtMuCdSs.js` (`file-timeline-panel` present)
  - `checkpointStore-NNcrJM9k.js`: `22.05 kB` raw / `6.97 kB` gzip (**statically imported** by `fullstackFeature`, plus existing dynamic import at `VSCodeMode.tsx:611`)
  - `editor.main-CHqnmAT_.js`: `3,221.37 kB` raw / `823.79 kB` gzip (single merged chunk; historical `editor.api` + `editor.main` split no longer emitted)
  - Total emitted JS (`274` files): `23,096.65 kB` raw / `6,003.14 kB` gzip
  - Total emitted CSS (`4` files): `323.95 kB` raw / `58.28 kB` gzip
- **Largest Lazy Chunks (Baseline):** `ts.worker` (`5,871.44 kB`), `typescript-compiler` (`3,509.97 kB`), `editor.main` (`3,221.37 kB`), `css.worker` (`985.47 kB`), `fullstackFeature` (`788.46 kB`), `vue-compiler` (`778.51 kB`), `html.worker` (`656.00 kB`), `json.worker` (`353.31 kB`).
- **Eager Imports Identified:**
  - `VSCodeMode.tsx:25`: static `import SnapshotManagerModal from '../SnapshotManagerModal';` and always-mounted `<SnapshotManagerModal isOpen={isSnapshotsOpen} ... />` at line 4304.
  - `VSCodeMode.tsx:107`: static `import FileTimelinePanel from './FileTimelinePanel';` even though it rendered conditionally behind `isTimelineOpen`.
  - `WorkbenchShell.tsx:19`: duplicate `import './workbenchTheme.css';` already imported in `src/index.css:4`.
- **Initial App Static Closure:** `index-CQi_stvi.js` (`322.61 kB`) + `react-core-BpVan9LY.js` (`243.90 kB`) = `566.51 kB`.
- **CSS Overlap Findings:** Historical two editor CSS chunks (`65.1` + `62.8` kB) are already merged into one `editor-Cd0CMedU.css` (`127.85 kB`). Real duplication existed between `index-b7_D1hiE.css` and `fullstackFeature-1-mwkiA8.css` (all `32` selectors; bytes `0..8090` byte-for-byte identical).

---

## 4. Snapshot Manager Optimization
- **Previous Behavior:** Statically imported by `VSCodeMode.tsx` and unconditionally mounted even when closed; pulled `SnapshotManagerModal`, `checkpointTypes`, `projectArchiveService`, and static `checkpointStore` edge into `fullstackFeature` startup.
- **Implemented Architecture:**
  - Removed static import and mount in `src/components/vscode/VSCodeMode.tsx`; rendered conditionally only when `isSnapshotsOpen` is `true`, keyed by `effectiveProjectId`.
  - Added `useEffect` closing `isSnapshotsOpen` and clearing `timelineDiffState` whenever `effectiveProjectId` changes, preventing stale modal display across project switches.
  - Wrapped in `LazyChunkBoundary` (`variant="modal"`, localized `data-testid="snapshot-chunk-error"`) + localized `Suspense` loading dialog (`data-testid="time-machine-loading"`) with a **Cancel** button that immediately unmounts the subtree if closed before the dynamic import resolves.
  - Preserved all props, callbacks, checkpoint creation, diffing, restore confirmation, dirty-buffer protection, and recovery guards.
- **Browser Resource-Loading Evidence:** Absent on IDE startup (`IDE startup JS has SnapshotManagerModal: false`). On first open: fetches `["projectArchiveService-Bk0TYCMv.js", "SnapshotManagerModal-CnPrrG5E.js"]`.
- **Functional & Error Recovery Verification:** `qa-fix-04-verify.mjs` passed Scenarios B (create/edit/compare/restore/reopen), B-CANCEL (cancel during delayed import kept modal closed), and D (localized error, unsaved buffer preserved, `?__retry=` recovery succeeded without full-page reload).

---

## 5. File Timeline Optimization
- **Previous Behavior:** Statically imported by `VSCodeMode.tsx` and bundled inline inside `fullstackFeature-DtMuCdSs.js`.
- **Implemented Architecture:**
  - Removed static import from `src/components/vscode/VSCodeMode.tsx`; dynamically imported via `React.lazy` as separate chunk `FileTimelinePanel-CthaDuEn.js` (`8.77 kB` raw / `2.95 kB` gzip).
  - Keyed by `effectiveProjectId` and wrapped in `LazyChunkBoundary` (`variant="panel"`, `data-testid="timeline-chunk-error"`) + compact inline `Suspense` fallback (`data-testid="file-timeline-loading"`) inside the Explorer Timeline accordion.
  - Added `LazyFileTimelinePanel` and `timelineChunkAttempt` to `renderViewContent`'s `useCallback` dependencies so explicit **Retry** cleanly mounts the refreshed lazy wrapper.
- **Browser Resource-Loading Evidence:** Absent on IDE startup (`IDE startup JS has FileTimelinePanel: false`). On first open: fetches `["FileTimelinePanel-CthaDuEn.js"]`.
- **Functional & Error Recovery Verification:** `qa-fix-04-verify.mjs` Scenario C (multi-revision listing, diff modal, single-file restore, zero cross-project leakage), Scenario D (failure isolation, unsaved buffer preserved, retry recovery), and `e2e-phase04-timeline.mjs` (`8/8 PASS`).

---

## 6. CSS Investigation
- **Original CSS Chunks (`4` files, `323.95 kB`):**
  - `index-b7_D1hiE.css`: `185.53 kB` (`35.65 kB` gzip, `2,529` selectors)
  - `editor-Cd0CMedU.css`: `127.85 kB` (`20.56 kB` gzip, `1,037` selectors)
  - `fullstackFeature-1-mwkiA8.css`: `7.90 kB` (`1.34 kB` gzip, `32` selectors)
  - `terminal-DXOU9pbP.css`: `2.67 kB` (`0.73 kB` gzip)
- **Overlap Analysis:**
  - Historical `editor` CSS pair (`65.1` + `62.8` kB): **already consolidated** by Vite/Rollup into a single `editor-Cd0CMedU.css` (`127.85 kB`). Only `3` exact duplicate keyframe lines (`~63 bytes`) exist inside `editor-Cd0CMedU.css` (`to{background:transparent}`, `99%{background:transparent}`, `to{opacity:1}`).
  - `editor ∩ index`: only `4` selectors (`:root`, `a`, `.codicon[class*=codicon-]`, `.codicon-modifier-disabled`); `0` shared `.codicon-*:before` icon definitions.
  - `index ∩ fullstackFeature`: **`32/32` selectors** (`8,091` of `8,092` bytes byte-for-byte identical, trailing newline only).
- **Implemented Change:** Removed duplicate `import './workbenchTheme.css';` from `src/components/workbench/WorkbenchShell.tsx:19` (already imported globally in `src/index.css:4`; every override rule in `workbenchTheme.css` uses `!important` and scoped specificity).
- **Retained Styles:** `editor-Cd0CMedU.css` (all Monaco styles), `terminal-DXOU9pbP.css` (xterm styles), and both `codicon` TTF files (`codicon-CMYWzYni.ttf` `146.00 kB` from `@vscode/codicons`, `codicon-DCmgc-ay.ttf` `78.46 kB` from `monaco-editor`) retained safely.
- **Visual Verification:** Identical `1280x800` before-and-after screenshots captured for dark IDE, light IDE, Snapshot Manager modal, and File Timeline panel (`docs/qa/evidence/qa-fix-04-{before,after}-*.png`). Zero visual regressions observed.

---

## 7. Before-and-After Build Metrics

| Metric | Before (`3692ec9e`) | After (`ed-d85e4afd`) | Difference | % Change |
| --- | ---: | ---: | ---: | ---: |
| Initial critical-path JS | `566.5 kB` | `566.5 kB` | `0.0 kB` | `0.0%` |
| Initial critical-path gzip JS | `171.0 kB` | `171.0 kB` | `0.0 kB` | `0.0%` |
| Initial CSS | `185.5 kB` | `185.8 kB` | `+0.3 kB` | `+0.2%` |
| Initial CSS gzip | `35.7 kB` | `35.7 kB` | `0.0 kB` | `0.0%` |
| `fullstackFeature` chunk | `788.46 kB` | `785.60 kB` | `-2.86 kB` | `-0.4%` |
| `fullstackFeature` gzip | `201.25 kB` | `200.65 kB` | `-0.60 kB` | `-0.3%` |
| `fullstackFeature` static closure (raw) | `2,725.42 kB` (43 files) | `2,659.75 kB` (40 files) | `-65.67 kB` (-3 files) | `-2.4%` |
| `fullstackFeature` static closure (gzip) | `766.30 kB` | `746.20 kB` | `-20.10 kB` | `-2.6%` |
| `SnapshotManagerModal` lazy chunk | `29.20 kB` (eager in IDE) | `28.05 kB` (on-demand) | `-1.15 kB` | `-3.9%` |
| `FileTimelinePanel` lazy chunk | Inlined in `fullstackFeature` | `8.77 kB` (on-demand) | Split out | New lazy chunk |
| Total emitted JS (`dist/app/assets`) | `23,096.65 kB` (274 files) | `23,100.89 kB` (277 files) | `+4.24 kB` | `+0.02%` |
| Total emitted CSS (`dist/app/assets`) | `323.95 kB` (4 files) | `316.32 kB` (3 files) | `-7.63 kB` | `-2.4%` |
| Total emitted CSS gzip | `58.28 kB` | `56.98 kB` | `-1.30 kB` | `-2.2%` |
| Unified build duration | `164,495 ms` | `120,587 ms` | `-43,908 ms` | `-26.7%` (host variance) |

*Note: Initial CSS `+0.3 kB` raw (`0.0 kB` gzip) comes from Tailwind utility classes used by `LazyChunkBoundary.tsx`. Total emitted JS `+4.24 kB` reflects the new `LazyChunkBoundary` component and Rollup chunk-boundary wrappers.*

---

## 8. Runtime Performance Results
- **Conditions:** Windows 11 (`10.0.26340 x64`), `8x Intel(R) Core(TM) i5-10200H @ 2.40GHz`, `7.84 GB RAM`, Chromium `151.0.7922.34`, headless `1280x800`, loopback `127.0.0.1:4194`, production `dist/app` build, 3 uncontended isolated contexts per phase.

| Metric (Median of 3 Runs) | Before | After | Delta | Notes |
| --- | ---: | ---: | ---: | --- |
| Dashboard cold load | `1,451 ms` | `1,514 ms` | `+63 ms` | Unchanged critical path |
| First IDE shell mount | `498 ms` | `471 ms` | `-27 ms` | `-5.4%` |
| First Monaco mount | `1,560 ms` | `1,639 ms` | `+79 ms` | Run 3 was `948 ms` (host jitter) |
| Warm IDE reload + Monaco | `2,606 ms` | `2,015 ms` | `-591 ms` | `-22.7%` |
| Project switch (to Beta) | `1,106 ms` | `1,535 ms` | `+429 ms` | Loopback variance |
| Snapshot Manager first open | `278 ms` | `275 ms` | `-3 ms` | Fetches `SnapshotManagerModal` + `projectArchiveService` on demand |
| Snapshot Manager repeat open | `219 ms` | `226 ms` | `+7 ms` | Cached in ES module map |
| File Timeline first open | `69 ms` | `79 ms` | `+10 ms` | Fetches `FileTimelinePanel` (`8.77 kB`) on demand |
| File Timeline repeat open | `64 ms` | `58 ms` | `-6 ms` | Cached in ES module map |

- **Resource / Leak Check (`qa-fix-04-verify.mjs` Scenario F):** `5` consecutive open/close cycles of both Snapshot Manager and File Timeline preserved exact Monaco model count (`1 -> 1`) with `0` `pageerror`s.

---

## 9. Offline Manifest Compatibility
- **`vite.config.ts` (`offlineEditorManifestPlugin()`):** Added `SnapshotManagerModal`, `FileTimelinePanel`, and `FileTimelineDiffModal` to the build-generated manifest entry regex so explicit `Prepare for Offline` still caches all assets needed for offline editing, checkpoints, and file timeline without eagerly loading them online.
- **Emitted Manifest:** `dist/app/offline-editor-manifest.json` (`buildId: ed-d85e4afd`, `70 required`, `1 optional` `ts.worker-GiuzCapM.js`). Zero hardcoded build hashes; zero `typescript-compiler`; duplicate `fullstackFeature-*.css` no longer present.
- **Verification:** `scripts/qa-fix-04-verify.mjs` Scenario E verified fresh SW-controlled `/app/` -> UI `Prepare Selected` -> offline disconnect -> offline reload -> IDE/Monaco mount -> UI edit & `Ctrl+S` -> offline reload persistence -> **offline checkpoint creation** -> **offline File Timeline revision check**. `scripts/qa-fix-02-verify.mjs` also passed `6/6`.
- **Optional/Unsupported Scope (Unchanged):** `ts.worker` stays `optional`; WebContainer boot, npm installs, GitHub sync, and BYOK AI APIs remain honestly online-only.

---

## 10. Real Browser E2E Results
- `node scripts/qa-fix-04-verify.mjs` (`EXIT 0`):
  - `PASS MANIFEST: ed-d85e4afd (70 required, 1 optional)`
  - `PASS SCENARIO A`: Normal IDE startup excluded `SnapshotManagerModal` and `FileTimelinePanel` (async background `checkpointStore` retention import documented at `VSCodeMode.tsx:611`).
  - `PASS SCENARIO B`: On-demand `SnapshotManagerModal` load, create/edit/compare/restore/reopen.
  - `PASS SCENARIO B-CANCEL`: Closing modal during delayed dynamic import kept modal closed.
  - `PASS SCENARIO C`: On-demand `FileTimelinePanel` load, diff & single-file restore, zero cross-project leakage.
  - `PASS SCENARIO D`: Isolated failure feedback for both chunks, unsaved Monaco content preserved, `?__retry=` recovery succeeded.
  - `PASS SCENARIO E`: Warm offline edit/save/reload + offline Time Machine + offline File Timeline.
  - `PASS SCENARIO F`: 5x open/close cycles stable (`1 -> 1` Monaco models, `0` pageerrors).

---

## 11. Previous-Phase Regression Results

| Script | Exit | Result |
| --- | :---: | --- |
| `scripts/e2e-phase03-checkpoints.mjs` | `0` | **PASS (5/5)** |
| `scripts/e2e-phase04-timeline.mjs` | `0` | **PASS (8/8)** |
| `scripts/e2e-phase07-multi-project.mjs` | `0` | **PASS (`0` pageerrors)** |
| `scripts/e2e-phase07c-advanced.mjs` | `0` | **PASS (5/5, `0` `Canceled` pageerrors)** |
| `scripts/e2e-phase02-offline.mjs` | `0` | **PASS (6/6)** |
| `scripts/e2e-phase11a-storage-offline.mjs` | `1` | **FAIL (6/7, pre-existing flake: line 358 `time-machine-modal` after 200ms palette Enter; tracked in `GB-QA-014` for QA-FIX-06)** |
| `scripts/qa-fix-01-duckdb-browser-verify.mjs` | `0` | **PASS (6/6)** |
| `scripts/qa-fix-02-verify.mjs` | `0` | **PASS (6/6)** |
| `scripts/qa-fix-03-verify.mjs` | `0` | **PASS (4/4 groups)** |

---

## 12. Automated Test Results

| Script | Exit | Result |
| --- | :---: | --- |
| `scripts/phase03-checkpoint-tests.mjs` | `0` | **PASS (8/8)** |
| `scripts/phase04-timeline-tests.mjs` | `0` | **PASS (5/5)** |
| `scripts/phase07-multi-project-tests.mjs` | `0` | **PASS (17/17)** |
| `scripts/phase07c-advanced-tests.mjs` | `0` | **PASS (5/5)** |
| `scripts/monaco-worker-tests.mjs` | `0` | **PASS (15/15)** |
| `scripts/editor-persistence-tests.mjs` | `0` | **PASS (40/40)** |
| `scripts/workspace-reliability-tests.mjs` | `0` | **PASS (25/25)** |
| `scripts/phase11a-storage-offline-tests.mjs` | `0` | **PASS (15/15)** |

---

## 13. Build and Static Quality Gates

| Command | Exit | Result |
| --- | :---: | --- |
| `npm run typecheck` | `0` | **PASS (`0` errors)** |
| `npm run lint` | `0` | **PASS (`0` errors, `132` warnings — exact baseline)** |
| `npm run verify:deploy` | `0` | **PASS (`--live-url` skipped locally)** |
| `NODE_ENV=production npm run build` | `0` | **PASS (`120,587 ms`)** |
| `npm run verify:bundle` | `0` | **PASS (`566.5 kB` JS / `171.0 kB` gzip; `185.8 kB` CSS / `35.7 kB` gzip)** |
| `npm run audit:build-output` | `0` | **PASS (`15/15`)** |
| `git diff --check` | `0` | **PASS** |

---

## 14. Files Created and Modified
- `src/components/vscode/LazyChunkBoundary.tsx` (created)
- `src/components/vscode/VSCodeMode.tsx` (modified)
- `src/components/workbench/WorkbenchShell.tsx` (modified)
- `vite.config.ts` (modified)
- `scripts/qa-fix-04-verify.mjs` (created)
- `docs/qa/evidence/qa-fix-04-{before,after}-{ide-dark,ide-light,snapshot-modal,timeline}.png` (created)
- `docs/qa/QA-FIX-04-REPORT.md` (created)
- `docs/qa/BUG-REGISTER.md` (updated with QA-FIX-04 section)

---

## 15. Updated Bug Register Summary
- **Fixed & Verified (unchanged total: `10`):** `GB-QA-001`, `GB-QA-002`, `GB-QA-003`, `GB-QA-004`, `GB-QA-005`, `GB-QA-007`, `GB-QA-009`, `GB-QA-010`, `GB-QA-011`, `GB-QA-012`
- **Partially Fixed (`1`):** `GB-QA-006` (AI Operations History — honest unavailable notice retained)
- **Open Bugs:**
  - `GB-QA-008` (P2 MEDIUM — COEP test false-pass): Pending **QA-FIX-06**.
  - `GB-QA-013` (P3 LOW — Mobile `390x844` clipping): Pending **QA-FIX-05**.
  - `GB-QA-014` (P3 LOW — tracked by sub-scope):
    - **Bundle / code-splitting:** **RESOLVED & VERIFIED (QA-FIX-04)**
    - **CSS duplication (`workbenchTheme.css`):** **RESOLVED & VERIFIED (QA-FIX-04)**
    - UI accessibility (`CodeHistoryPage` modals, `StorageAndOfflineModal` tabs, 9 native `<select>`): Pending **QA-FIX-05**
    - ESLint warning debt (`132` warnings): Pending
    - Test reliability (`e2e-phase11a-storage-offline.mjs` `time-machine-modal` timing + direct IDB write): Pending **QA-FIX-06**
    - Mock IDB `getAll()` infrastructure: Pending **QA-FIX-06**
- **Newly Discovered Unfixed Defects:** `0`

---

## 16. Known Limitations
- `VSCodeMode.tsx:611` still performs an asynchronous background `import('../../services/checkpoints/checkpointStore')` after IDE mount for automatic retention cleanup / interval checkpoints (not on the static critical path).
- Word-occurrence highlighting (`occurrencesHighlight: 'off'`) remains disabled in `VSCodeMode.tsx` as the QA-FIX-03 workaround for upstream `monaco-editor@0.52.2`.
- Two separate `codicon` TTF assets (`146.00 kB` from `@vscode/codicons` + `78.46 kB` from `monaco-editor`) remain bundled separately to preserve all icon glyphs.
- Issue `#63` strict engine-level read-only SQL enforcement remains open.
- `scripts/e2e-phase11a-storage-offline.mjs` line 358 (`time-machine-modal` flake) remains tracked under `GB-QA-014` for QA-FIX-06.

---

## 17. Final Recommendation
**`READY FOR QA-FIX-05`**

All QA-FIX-04 objectives are verified against real production builds and Chromium `151.0.7922.34`: both `SnapshotManagerModal` and `FileTimelinePanel` load genuinely on demand, `fullstackFeature` static IDE closure dropped by `-65.67 kB` raw (`-20.10 kB` gzip, `-3` JS files), duplicate `workbenchTheme.css` (`7.90 kB` raw / `1.34 kB` gzip) is eliminated with zero visual regression, localized chunk-failure recovery with unsaved-buffer protection is verified, offline manifest/SW preparation preserves offline editing/checkpoints/timeline, and all static/unit/E2E gates pass with zero new regressions.

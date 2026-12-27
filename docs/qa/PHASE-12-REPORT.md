# GB Coder: Phase 12 Report

**Automated Visual Regression & Visual Regression Board (Issues #163 & #71)**

- **Date:** 2026-12-27
- **Branch:** `main`
- **Starting HEAD:** `ac0417d6`
- **Build Commit:** `c760bc6c` (`c760bc6c774a579fbeca728a34f56d5e6017ed56`)
- **Build Timestamp:** `2026-12-27T11:49:54.565Z` (`200,443 ms`, status `SUCCESS`, total `dist/` `68,968,343` B)
- **Node.js / npm:** `v26.4.0` / `11.17.0`
- **Scope:** Issue `#163` (`F-P12-01`), Issue `#71` (`F-P12-02`), carry-over fixes `GB-QA-027` and `GB-QA-028`

---

## 1. Executive Summary

Phase 12 delivers the shared local-first **Visual Regression** architecture (lazy Web Worker pixel comparison, project-scoped IndexedDB baseline storage, volatile guest isolation, authorized `getDisplayMedia` + `CropTarget` capture path, and validated PNG/JPEG/WebP screenshot import), the lazy **Visual Regression Board** UI, and resolves both Phase 11B-FOLLOWUP carry-over polish findings (`GB-QA-027` and `GB-QA-028`).

- **Issue `#163` (`F-P12-01` Automated Visual Regression):** **`PARTIALLY WORKING`**. Pixel comparison (`premultiplied-rgba-chebyshev-v1`), worker offload, tolerance controls, real rendered preview-iframe diff detection (`8,922 px` / `11.9278%`), incompatible dimension rejection, SVG rejection, denial/unsupported handling, baseline immutability, and default-OFF opt-in auto-compare are all verified. Interactive OS/browser `getDisplayMedia` permission approval (`VR-03`) and live continuous stream auto-compare (`VR-18`) remain `BLOCKED` for unattended headless Chromium automation and require manual interactive verification.
- **Issue `#71` (`F-P12-02` Visual Regression Board):** **`VERIFIED WORKING`**. Review views (Side-by-Side, Baseline, Current, Difference, Overlay), viewport/status filters, cancel/confirm single-result approval leaving other viewports/scenarios/projects intact, reload persistence, offline review, guest isolation, keyboard Escape, and `10/10` dark/light responsive matrix all passed (`0` pageerrors).
- **Carry-over Fixes:** **`GB-QA-027`** and **`GB-QA-028`** are both **FIXED AND VERIFIED**.
- **Original 48-Feature Matrix:** Unchanged at `44/48 = 91.7%` verified working, `1` partial (`F-CORE-04`), `3` blocked, `0` broken, `0` not implemented.
- **Expanded 50-Feature Inventory:** `50` tracked, `50` implemented, `45` verified working, `2` partially working (`F-CORE-04`, `F-P12-01`), `3` blocked (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`), `0` broken (`45 / 50 = 90.0%`).

## 2. Repository Baseline

- Branch: `main`, starting HEAD: `ac0417d6`.
- Environment: Windows, PowerShell 5.1, Node.js `v26.4.0`, npm `11.17.0`.
- Owner policy preserved (local development only; strict CSP, COOP, COEP, opaque `sandbox="allow-scripts"`, and Monaco HTML mitigation retained; no production release approval).
- Prior Phase 11B-FOLLOWUP bundle baseline: Initial JS `616,909 B` (`185,590 B` gzip), Initial CSS `189,971 B` (`36,538 B` gzip), offline manifest `74` required / `1` optional, SW precache `16` entries (`809.64 KiB`).

## 3. Issue #163 Requirements Mapping

PDF handoff p. 5: *"Compare actual preview captures manually or after opted-in updates. Set viewport and tolerance. Detect a real style change without replacing the approved baseline."* Full GitHub issue body unavailable.

| Criterion | Status | Evidence |
| --- | --- | --- |
| `VR-01` Open visual regression tool | **PASS** | Command Palette & preview toolbar `Visual` button |
| `VR-02` Select responsive viewport | **PASS** | Reuses Phase 05 `RESPONSIVE_PRESETS` + custom + orientation |
| `VR-03` Live authorized preview capture | **BLOCKED** | Unattended headless Chromium cannot approve interactive `getDisplayMedia` OS permission prompt; real rendered iframe PNGs tested via import pipeline |
| `VR-04` Create approved baseline | **PASS** | Stored in `gb-coder-visual-regression` (labeled `Imported Image`) |
| `VR-05` Compare unchanged preview | **PASS** | `Match` (`0` differing pixels) |
| `VR-06` Modify actual project CSS style | **PASS** | `#2563eb` -> `#ea580c` in `VISUAL-A` `style.css` |
| `VR-07` Capture changed preview | **PASS** | Real rendered `preview-iframe` PNG (`340x220`) |
| `VR-08` Detect actual visual difference | **PASS** | `Exceeds Tolerance` + real crimson diff image (`evidence-diff.png`) |
| `VR-09` Verify pixel count & percentage | **PASS** | `8,922 px` / `11.9278%` of `74,800` pixels |
| `VR-10` Tolerance alters outcome | **PASS** | Raising allowed diff to `100%` flipped status to `Difference Detected` |
| `VR-11` Baseline unchanged after compare | **PASS** | Baseline SHA-256 identical before/after comparison |
| `VR-12` Explicit approval replaces selected only | **PASS** | Revision incremented for selected scenario only |
| `VR-13` Incompatible dimensions reported | **PASS** | `340x220` vs `64x48` -> `Incompatible Size` (no rescaling) |
| `VR-14` Permission denial handled | **PASS** | `NotAllowedError` surfaces `Capture denied` alert cleanly |
| `VR-15` Unsupported capability handled | **PASS** | Badge `IMPORT ONLY`, live capture disabled (`GB-QA-029` fixed) |
| `VR-16` Malformed/SVG file rejected | **PASS** | SVG script payload blocked cleanly |
| `VR-17` Worker & stream cleanup | **PASS** | Terminated on close/cancel/project switch/guest exit |
| `VR-18` Opt-in automatic comparison | **BLOCKED** | Requires live authorized `getDisplayMedia` session in interactive browser |
| `VR-19` Auto-compare defaults OFF | **PASS** | `DEFAULT_VISUAL_SETTINGS.autoCompareEnabled === false` |
| `VR-20` Auto-compare never replaces baseline | **PASS** | `saveComparisonResult` never writes `approvedBaselineId` |

## 4. Issue #71 Requirements Mapping

PDF handoff p. 5: *"Review baseline, current image and difference using #163. Filter by viewport. Approving one result must leave the other baselines untouched."* Full GitHub issue body unavailable.

- `BOARD-01..18`: **`12/12` composite checks PASS** in `scripts/e2e-phase12-visual-board.mjs` (`0` pageerrors).

## 5. Browser Capture Capability Matrix

| Path | Actual Pixels | Browser Support | Permission | Sandbox Safe | Offline |
| --- | --- | --- | --- | --- | --- |
| Direct iframe DOM (`html-to-image`) | No (opaque) | Blocked by design | N/A | Disabled (`allow-scripts` only) | N/A |
| `getDisplayMedia` + `CropTarget.fromElement` | Yes | Chromium desktop | Explicit user gesture | Yes | Yes (tab) |
| `getDisplayMedia` tab-only crop | Yes | Browsers w/ `getDisplayMedia` | Explicit user gesture (`displaySurface === 'browser'`) | Yes | Yes (tab) |
| Imported PNG/JPEG/WebP | Yes (user-supplied) | All | File picker | Yes (SVG/HTML blocked) | Yes |

## 6. Actual Preview Capture Results

- Real rendered preview PNGs (`340x220`) from `VISUAL-A`'s opaque sandboxed `preview-iframe` verified end-to-end through the real file import pipeline (`Imported Image` badge).
- Evidence PNGs saved under `docs/qa/evidence/phase12/`:
  - [evidence-baseline.png](evidence/phase12/evidence-baseline.png) (`6,788 B`)
  - [evidence-current-changed.png](evidence/phase12/evidence-current-changed.png) (`6,790 B`)
  - [evidence-diff.png](evidence/phase12/evidence-diff.png) (`5,814 B`)
- Live interactive `getDisplayMedia` consent dialog remains honestly marked `BLOCKED` for headless automation.

## 7. Screenshot Privacy and Permission Handling

- Rejects full-screen/other-window captures when `CropTarget` is unavailable (`displaySurface !== 'browser'`).
- Never stores uncropped full-screen frames.
- Stops all `MediaStreamTrack`s on capture completion, cancel, error, modal close, project switch, or guest end.
- Rejects SVG/HTML imports, verifies binary magic bytes (PNG/JPEG/WebP), caps dimensions (`3840 px`) and size (`8 MiB`).
- Zero remote screenshot uploads.

## 8. Baseline Storage Architecture

- Dedicated IndexedDB `gb-coder-visual-regression` (v1) with stores `scenarios`, `images`, `results` (indexed by `projectId` / `scenarioId`). Never stores screenshots in `localStorage`.
- Settings key `gb-coder-visual-regression-settings-v1` holds non-sensitive thresholds only.
- Guest sessions use volatile in-memory Maps only (`clearGuestVisualRegression()`).

## 9. Pixel Comparison Algorithm

- Pure engine `src/services/visualRegression/visualComparisonCore.ts` (`premultiplied-rgba-chebyshev-v1`):
  - Exact dimensions required; never rescales.
  - Premultiplies RGB by `alpha / 255` so hidden RGB under `alpha = 0` produces `0` delta.
  - Per-pixel delta: `max(|r1a-r2a|, |g1a-g2a|, |b1a-b2a|, |a1-a2|) / 255`.
  - Diff pixel when `delta > pixelTolerance` (default `0.05` = `5%`).
  - `diffPercent = (differingPixels / comparedPixels) * 100` (4 decimal places).
  - Status: `0` -> `match`, `<= allowedDiffPercent` -> `difference-detected`, `> allowedDiffPercent` -> `exceeds-tolerance`.
  - Diff image: dimmed grayscale context + opaque crimson `(239, 68, 68, 255)` for changed pixels.
- Offloaded to lazy Web Worker `visualRegressionWorker.ts` with transferable `ArrayBuffer`s.

## 10. Tolerance Verification

- Unit (`VR-U5`): same 5-pixel delta (`+20/255 = 0.0784`) produces `exceeds-tolerance` (`5% / 1%`), `difference-detected` (`5% / 5%`), and `match` (`10% / 0%`).
- Browser (`VR-10`): real `11.9278%` diff flipped from `Exceeds Tolerance` to `Difference Detected` when allowed diff raised to `100%`.

## 11. Manual Comparison Workflow

Verified `3/3` consecutive runs (`VR-WORKFLOW-RUN-1..3`, `0` pageerrors): create scenario -> store baseline -> compare unchanged (`Match`) -> change CSS -> compare changed (`Exceeds Tolerance`, `8,922 px` / `11.9278%`) -> verify baseline SHA-256 unchanged -> explicit approval -> verify source files untouched.

## 12. Automated Comparison Workflow

- Opt-in toggle (`Auto-Compare: OFF` by default) starts an authorized live capture session with `onEnded` halt handling and debounced comparisons (`1200 ms` default). Never auto-approves baselines.
- Live headless test remains `BLOCKED` pending interactive user permission consent.

## 13. Visual Regression Board

- Opened from Preview toolbar (`Visual` button) and Command Palette (`Visual Regression: Open Visual Regression Board`).
- View modes: Side-by-Side, Baseline, Current, Difference, Overlay (with opacity slider).
- Viewport & status filters, custom ARIA preset listbox (zero native `<select>`), exact metrics bar.

## 14. Individual Baseline Approval

- Confirmation `role="alertdialog"` identifies project, scenario, viewport, and diff `%`.
- `approveResultAsBaseline()` enforces `projectId`, `expectedProjectId`, and `expectedBaselineRevision`.
- Verified across `3/3` isolation runs (`BOARD-ISOLATION-RUN-1..3`): approving `Header Desktop` updated ONLY `Header Desktop`; `Header Mobile` and `VISUAL-B` retained identical `approvedBaselineId` and `revision`.

## 15. Cross-Project Isolation

- Verified in `BOARD-U3`, `BOARD-U4`, `BOARD-ISOLATION-RUN-1..3`, and `e2e-phase12-visual-board.mjs`: `VISUAL-A` cannot inspect, approve, or delete `VISUAL-B` baselines.

## 16. Guest Session Isolation

- Guest badge reads `GUEST MEMORY ONLY`.
- `BOARD-U5` & `BOARD-GUEST-ISOLATION`: `0` IndexedDB leaks, `0` `localStorage` leaks; cleaned on session end via dynamic import in `App.tsx`.

## 17. Offline Verification

- `BOARD-18`: offline comparison of local PNGs succeeded with `ctx.setOffline(true)`.
- All Phase 12 UI, store, and worker chunks stay lazy and absent from `dist/app/index.html`; `monacoInPrecache: false`.

## 18. GB-QA-027 Remediation

- **Fixed & Verified** in `src/components/storageLab/BrowserStorageLabModal.tsx`: header subtitle now dynamically matches active mode (`permitted project-scoped storage records` in Actual mode vs `isolated virtual lab state` in Simulated mode vs guest/unavailable notices). Confirmed in `GB-QA-027` E2E check and screenshot.

## 19. GB-QA-028 Remediation

- **Fixed & Verified** in `src/components/storageLab/ActualProjectStoragePanel.tsx`: replaced narrow `table-fixed` + `break-all` with responsive stacked mobile cards (`< md`) and aligned CSS grid columns (`>= md`) using `[overflow-wrap:anywhere]`, zero duplicate `data-testid`s. Confirmed visually in [storage-lab-actual-390x844-dark.png](evidence/phase12/storage-lab-actual-390x844-dark.png) (`0px` overflow).

## 20. Automated Test Results

| Suite | Result | Exit | Duration |
| --- | --- | --- | --- |
| `scripts/phase12-visual-regression-tests.mjs` | `9/9 PASS` | `0` | `<1 s` |
| `scripts/phase12-visual-board-tests.mjs` | `6/6 PASS` | `0` | `<1 s` |
| `scripts/phase05-responsive-tests.mjs` | `4/4 PASS` | `0` | `1,211 ms` |
| `scripts/phase08-audit-tests.mjs` | `5/5 PASS` | `0` | `618 ms` |
| `scripts/phase10-visual-edit-tests.mjs` | `5/5 PASS` | `0` | `486 ms` |
| `scripts/phase07-multi-project-tests.mjs` | `17/17 PASS` | `0` | `1,229 ms` |
| `scripts/editor-persistence-tests.mjs` | `40/40 PASS` | `0` | `15,895 ms` |
| `scripts/workspace-reliability-tests.mjs` | `25/25 PASS` | `0` | `~6 s` |
| `scripts/backup-restore-tests.mjs` | `40/40 PASS` | `0` | `10,161 ms` |
| `scripts/phase11b-guest-session-tests.mjs` | `9/9 PASS` | `0` | `998 ms` |
| `scripts/phase11b-storage-lab-tests.mjs` | `8/8 PASS` | `0` | `343 ms` |
| `scripts/phase11b-actual-storage-tests.mjs` | `8/8 PASS` | `0` | `1,045 ms` |

## 21. Real-Browser Verification

Initial runs preserved honestly:
- `e2e-phase12-visual-regression.mjs` Run 1: `EXIT=1` (waited 300ms instead of import alert).
- `e2e-phase12-visual-regression.mjs` Run 2: `EXIT=1` (real `358x666` vs `358x636` toast height shift caused `Incompatible Size` — fixed test clip to `340x220`).
- `e2e-phase12-visual-regression.mjs` Run 3: `EXIT=1` (invalid hardcoded 2x2 base64 PNG in `VR-13` — replaced with canvas `64x48` PNG).
- `e2e-phase12-visual-regression.mjs` Run 4: `EXIT=1` (real bug `GB-QA-029`: `hasRegionCapture` checked `CropTarget` without `hasDisplayMedia` — fixed in `visualCaptureService.ts` and rebuilt).
- `qa-fix-05-verify.mjs` Run 1: `EXIT=1` (known intermittent `history-language-filter` selector timeout); Rerun: `EXIT=0` (`36` matrix rows, `0` pageerrors).

Final passing runs:
- `scripts/e2e-phase12-visual-regression.mjs`: `22 PASS`, `1 BLOCKED` (`VR-03`), `0 FAIL` (`EXIT=0`, `67,692 ms`)
- `scripts/e2e-phase12-visual-board.mjs`: `12/12 PASS` (`EXIT=0`, `85,303 ms`)

## 22. Stress and Cleanup Tests

- `VR-WORKFLOW-RUN-1..3`: `3/3 PASS` (`0` pageerrors).
- `BOARD-ISOLATION-RUN-1..3`: `3/3 PASS` (`0` pageerrors).
- `GUEST-17` rapid lifecycle cycles: `5/5 PASS`.
- `ACTUAL-STRESS-ITER-1..3`: `3/3 PASS`.

## 23. Responsive and Accessibility Results

- `BOARD-16..17`: `10/10` viewport x theme matrix (`320x568`, `390x844`, `768x1024`, `1366x768`, `1920x1080` x `dark`/`light`), `0px` horizontal overflow, `0` pageerrors.
- Visually inspected `vr-board-1366x768-dark.png`, `vr-board-1366x768-light.png`, `vr-board-390x844-dark.png`, `vr-board-390x844-light.png`, and `storage-lab-actual-390x844-dark.png`.
- Custom ARIA listbox, dialog focus trap, Escape hierarchy, accessible image `alt` descriptions, zero emoji/em/en dashes, zero native `<select>`.

## 24. Regression Results

| Suite | Result | Exit | Duration |
| --- | --- | --- | --- |
| `scripts/e2e-phase05-responsive.mjs` | `9/9 PASS` | `0` | `17,153 ms` |
| `scripts/e2e-phase08-audit.mjs` | `4/4 PASS` | `0` | `10,102 ms` |
| `scripts/e2e-phase10-visual-edit.mjs` | `9/9 PASS` | `0` | `15,628 ms` |
| `scripts/e2e-phase07-multi-project.mjs` | `PASS` | `0` | `8,943 ms` |
| `scripts/e2e-phase07c-advanced.mjs` | `5/5 PASS` | `0` | `12,079 ms` |
| `scripts/e2e-phase11a-storage-offline.mjs` | `9/9 PASS` | `0` | `65,303 ms` |
| `scripts/e2e-phase11b-guest-session.mjs` | `17/17 PASS` | `0` | `23,114 ms` |
| `scripts/e2e-phase11b-storage-lab.mjs` | `14/14 PASS` | `0` | `48,191 ms` |
| `scripts/e2e-phase11b-actual-storage.mjs` | `30/30 PASS` | `0` | `65,561 ms` |
| `scripts/qa-fix-05-verify.mjs` (rerun; Run 1 flake `EXIT=1`) | `PASS` (`36` rows) | `0` | `19,000 ms` |
| `scripts/qa-followup-04-verify.mjs` | `5/5` + Scenario E PASS | `0` | `91,708 ms` |
| `scripts/final-qa-fix-02-verify.mjs` | `PASS` (`10/10` matrix) | `0` | `78,099 ms` |

Historical PNGs rewritten by `final-qa-fix-02-verify.mjs` were restored via `git checkout -- docs/qa/evidence/final-qa-fix-02`.

## 25. Security Audit

- `npm audit --omit=dev`: `0` critical, `1` high, `1` moderate (`2` total — `GB-QA-015`).
- `npm audit`: `0` critical, `1` high, `1` moderate (`2` total).
- `apps/marketing` audit: `0` vulnerabilities.
- Strict CSP (`worker-src 'self' blob:`), COOP, COEP, and opaque iframe sandbox preserved unweakened.

## 26. Production Build and Bundle Metrics

Static import leak caught & fixed during Phase 12: moving `clearGuestVisualRegression` in `src/App.tsx` to a dynamic `import()` trimmed initial JS from `628.9 kB` down to `602.8 kB` (`-26.1 kB` raw / `-7.4 kB` gzip).

| Metric | Phase 11B-FOLLOWUP | Phase 12 | Delta |
| --- | --- | --- | --- |
| Initial JS (raw) | `616,909 B` | `617,237 B` | `+328 B` (`+0.05%`) |
| Initial JS (gzip) | `185,590 B` | `185,708 B` | `+118 B` (`+0.06%`) |
| Initial CSS (raw) | `189,971 B` | `191,141 B` | `+1,170 B` (`+0.62%`) |
| Initial CSS (gzip) | `36,538 B` | `36,800 B` | `+262 B` (`+0.72%`) |
| Offline manifest | `74` req / `1` opt | `74` req / `1` opt | `0` |
| SW precache | `16` (`809.64 KiB`) | `16` (`811.10 KiB`) | `+1.46 KiB` |
| `monacoInPrecache` | `false` | `false` | Unchanged |
| `vrInIndexHtml` | N/A | `false` | Lazy-loaded |

Emitted lazy chunks: `VisualRegressionBoardModal-*.js`, `visualRegressionStore-*.js`, `visualRegressionWorker-*.js`.

## 27. Updated Feature Inventory

- **Original 48-feature inventory:** `48` tracked, `48` implemented, `44` verified working, `1` partially working (`F-CORE-04`), `3` blocked (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`), `0` broken, `0` not implemented (`44 / 48 = 91.7%`).
- **Expanded 50-feature inventory (adds `F-P12-01`, `F-P12-02`):** `50` tracked, `50` implemented, `45` verified working, `2` partially working (`F-CORE-04`, `F-P12-01`), `3` blocked, `0` broken (`45 / 50 = 90.0%`).

## 28. Files Created and Modified

- Created: `src/services/visualRegression/visualRegressionTypes.ts`, `visualComparisonCore.ts`, `visualRegressionWorker.ts`, `visualCaptureService.ts`, `visualComparisonService.ts`, `visualRegressionStore.ts`
- Created: `src/components/visualRegression/VisualRegressionBoardModal.tsx`
- Modified: `src/components/storageLab/BrowserStorageLabModal.tsx` (`GB-QA-027`)
- Modified: `src/components/storageLab/ActualProjectStoragePanel.tsx` (`GB-QA-028`)
- Modified: `src/components/workbench/WorkbenchLivePreview.tsx` (`Visual` button)
- Modified: `src/components/vscode/VSCodeMode.tsx` (lazy loader, Command Palette, preview ref wiring)
- Modified: `src/App.tsx` (dynamic guest cleanup import)
- Created: `scripts/phase12-visual-regression-tests.mjs`, `phase12-visual-board-tests.mjs`, `e2e-phase12-visual-regression.mjs`, `e2e-phase12-visual-board.mjs`
- Created: `docs/features/VISUAL_REGRESSION.md`
- Created: `docs/qa/PHASE-12-REPORT.md`, `PHASE-12-RESULTS.json`, `PHASE-12-FEATURE-MATRIX.md`
- Appended: `docs/qa/BUG-REGISTER.md`
- Evidence: `docs/qa/evidence/phase12/` (`8` PNGs)

## 29. Remaining Limitations

- Interactive user approval of `getDisplayMedia` + `CropTarget` (`VR-03`) and live continuous stream auto-compare (`VR-18`) cannot be completed unattended in headless Chromium; manual interactive desktop Chrome verification is required to promote `F-P12-01` from `PARTIALLY WORKING` to `VERIFIED WORKING`.
- Full GitHub issue bodies for `#163` and `#71` were unavailable.
- Existing upstream/env blockers unchanged (`GB-QA-015`, `GB-QA-016`, live BYOK, Supabase, Redis, GitHub remote, WebContainer, native WASM, Firefox/WebKit, desktop zoom, Linux CI, Issue `#63` engine-level read-only SQL).

## 30. Final Recommendation

**B. PHASE 12 PARTIALLY COMPLETE — ADDITIONAL WORK REQUIRED**

# GB Coder: Phase 12 Feature Matrix (Revised)

Starting HEAD `f6bf9d92` | Branch `main` | Build `2026-12-27T15:19:55.430Z` | Date `2026-12-27`.

Supersedes [PHASE-12-FEATURE-MATRIX.md](PHASE-12-FEATURE-MATRIX.md) following Phase 12-FOLLOWUP privacy hardening, defect fixes (`GB-QA-030`..`GB-QA-033`), and regression verification.

## Original 48-Feature Inventory (Unchanged)
- Tracked: `48` | Implemented: `48` | Verified working: `44` | Partially working: `1` (`F-CORE-04`) | Blocked: `3` (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`) | Broken: `0` | Not implemented: `0` | Rate: `44 / 48 = 91.7%`.
- Zero regressions across all re-tested original features.

## Phase 12 Feature Status (Reassessed)

| ID | Feature | Issue | Status | Evidence & Remaining Limitations |
| --- | --- | --- | --- | --- |
| `F-P12-01` | Automated Visual Regression | `#163` | **PARTIALLY WORKING** | `phase12-visual-regression-tests` `9/9 PASS`; `phase12-followup-capture-tests` `12/12 PASS`; `e2e-phase12-visual-regression` `25 PASS`, `1 BLOCKED` (`VR-03`), `0 FAIL` (incl. `VR-15B`, `VR-WRONG-SURFACE`, `VR-FAIL-CLOSED`). Fixed `GB-QA-030` (fail-closed tab identity + Capture Handle + disabled unverified tab-crop fallback), `GB-QA-031` (Element Capture + Region Capture modal hide), and `GB-QA-032` (`staticFallbackDoc` `onLoad` for auto-compare + stale-closure guards + `LIVE CAPTURE ACTIVE` indicator). `VR-03` and `VR-18` remain `BLOCKED` pending owner interactive `getDisplayMedia` acceptance via `scripts/manual-live-capture-qa.mjs`. |
| `F-P12-02` | Visual Regression Board | `#71` | **VERIFIED WORKING** | `phase12-visual-board-tests` `6/6 PASS`; `e2e-phase12-visual-board` `12/12 PASS` (`3/3` baseline approval isolation runs, filters, view modes, reload persistence, offline comparison, guest isolation, `10/10` viewport x theme matrix, `0` pageerrors). |

## Expanded 50-Feature Summary
- Tracked: `50` | Implemented: `50` | Verified working: `45` | Partially working: `2` (`F-CORE-04`, `F-P12-01`) | Blocked: `3` | Broken: `0` | Not implemented: `0` | Rate: `45 / 50 = 90.0%`.
- **Promotion criterion for `F-P12-01` -> `VERIFIED WORKING` (`46/50 = 92.0%`):** Owner runs `node scripts/manual-live-capture-qa.mjs` in desktop Chrome and completes `VR-03` (`LIVE-01..15`) and `VR-18` (`AUTO-01..18`) with real captured PNG evidence saved to `docs/qa/evidence/phase12-followup/`.

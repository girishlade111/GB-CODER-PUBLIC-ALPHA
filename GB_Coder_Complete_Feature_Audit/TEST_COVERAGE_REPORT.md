# Test Coverage Report

## Formulas & Denominators

- **Feature testing coverage:** Tested features (76) / Applicable discovered features (81) × 100 = **93.8%**
  - Excluded from denominator: 1 intentionally unsupported capabilities.
  - Note: Coverage reflects **discovered features (82)** only; undiscovered hidden flows are not claimed.
- **Suite execution pass rate:** Passed (139) / Total executed suites (142) × 100 = **97.9%**

## Category Health Breakdown

| Category | Total | Pass | Partial | Fail | Unstable | Other (Blocked/Placeholder/Not Tested/Unsupported) |
| --- | --- | --- | --- | --- | --- | --- |
| Application startup | 8 | 7 | 0 | 0 | 0 | 1 |
| Dashboard | 5 | 5 | 0 | 0 | 0 | 0 |
| Monaco editor | 8 | 8 | 0 | 0 | 0 | 0 |
| File management | 4 | 4 | 0 | 0 | 0 | 0 |
| Runtime engines | 21 | 21 | 0 | 0 | 0 | 0 |
| Additional features | 7 | 6 | 0 | 0 | 0 | 1 |
| Terminal | 2 | 2 | 0 | 0 | 0 | 0 |
| Live preview | 4 | 4 | 0 | 0 | 0 | 0 |
| GitHub integration | 4 | 3 | 0 | 0 | 0 | 1 |
| Project import | 1 | 1 | 0 | 0 | 0 | 0 |
| Project export | 2 | 1 | 0 | 0 | 0 | 1 |
| Templates | 1 | 1 | 0 | 0 | 0 | 0 |
| Storage | 2 | 2 | 0 | 0 | 0 | 0 |
| PWA and offline | 2 | 2 | 0 | 0 | 0 | 0 |
| Authentication | 1 | 1 | 0 | 0 | 0 | 0 |
| Security | 3 | 3 | 0 | 0 | 0 | 0 |
| UI/UX | 1 | 1 | 0 | 0 | 0 | 0 |
| Accessibility | 1 | 1 | 0 | 0 | 0 | 0 |
| Standalone editor | 1 | 1 | 0 | 0 | 0 | 0 |
| Marketing website | 1 | 1 | 0 | 0 | 0 | 0 |
| Browser compatibility | 3 | 1 | 0 | 0 | 0 | 2 |

## Existing & Final Automated Suite Results

- **Existing unit/integration/security scripts:** 76 total — **76 PASS**, **0 FAIL**, **0 TIMEOUT**.
- **Existing browser E2E scripts:** 23 total — **21/23 effective PASS** after re-runs:
  - Batch run passed 19/23.
  - `e2e-phase2-workbench.mjs`: **37/37 PASS** (fixed test selector `tree-file`, active-tab assertion, and `dirtyDot.count()`).
  - `e2e-phase08-webcontainer-smoke.mjs`: **PASS** (`SMOKE 1, 2a, 2b HMR, 3 PASS`; initial run was transient `w-corp-staticblitz.com` reset).
  - `e2e-workspace-app.mjs`: **13/13 current-policy scenarios PASS** (exact `WS_SCENARIO` matching incl. `S10` & `S11`); 4 outdated pre-policy scenarios (`S2b`, `S3`, `S8b`, `S9`).
  - `mr15-cross-browser-smoke.mjs`: 1/3 PASS (Chromium PASS; Firefox/WebKit blocked by host proxy).
- **Final Regression Checks (`verify-final-regression.mjs`):** **6/6 PASS** (headers, marketing/QR, lazy-boot + retired `/mpreview`, overlapping autosave failure/retry/reload, SessionRecoveryModal Escape, a11y + responsive).
- **Phase 2 Verification (`verify-phase2-fixes.mjs`):** **10/10 PASS**.
- **Remaining MR-10/11/12 runtimes:** 11 total — **11 PASS**, **0 FAIL** (incl. `duckdb` 30.8s!).
- **WebContainer MR-07:** 1/1 **PASS** (Vite TS, Hono, Fastify).
- **MR-14 Live 15-Framework Retest:** **10/15 browser-verified** (incl. Next.js 15.5.12), 1 native blocker (Gatsby), 2 install fails (SvelteKit, Angular), 2 60s timeouts (Astro, Nuxt).
- **Standalone Static Editor:** **9/9 PASS**.
- **Static Gates:** **5/5 PASS** (`typecheck`, `tsc-node`, `lint`, `verify:deploy`, `verify:bundle`).
- **Custom Browser Core + Prod Smoke:** 17 checks — **16 PASS, 1 PARTIAL (`UI-01`), 0 FAIL**.

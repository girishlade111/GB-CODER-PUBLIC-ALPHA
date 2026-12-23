# Test Coverage Report

## Formulas & Denominators

- **Feature testing coverage:** Tested features (76) / Applicable discovered features (81) × 100 = **93.8%**
  - Excluded from denominator: 1 intentionally unsupported capabilities.
  - Note: Coverage reflects **discovered features (82)** only; undiscovered hidden flows are not claimed.
- **Suite execution pass rate:** Passed (123) / Total executed suites (133) × 100 = **92.5%**

## Category Health Breakdown

| Category | Total | Pass | Partial | Fail | Unstable | Other (Blocked/Placeholder/Not Tested/Unsupported) |
| --- | --- | --- | --- | --- | --- | --- |
| Application startup | 8 | 7 | 0 | 0 | 0 | 1 |
| Dashboard | 5 | 5 | 0 | 0 | 0 | 0 |
| Monaco editor | 8 | 7 | 0 | 1 | 0 | 0 |
| File management | 4 | 4 | 0 | 0 | 0 | 0 |
| Runtime engines | 21 | 20 | 0 | 0 | 1 | 0 |
| Additional features | 7 | 5 | 0 | 1 | 0 | 1 |
| Terminal | 2 | 2 | 0 | 0 | 0 | 0 |
| Live preview | 4 | 4 | 0 | 0 | 0 | 0 |
| GitHub integration | 4 | 3 | 0 | 0 | 0 | 1 |
| Project import | 1 | 1 | 0 | 0 | 0 | 0 |
| Project export | 2 | 1 | 0 | 0 | 0 | 1 |
| Templates | 1 | 1 | 0 | 0 | 0 | 0 |
| Storage | 2 | 1 | 1 | 0 | 0 | 0 |
| PWA and offline | 2 | 1 | 1 | 0 | 0 | 0 |
| Authentication | 1 | 1 | 0 | 0 | 0 | 0 |
| Security | 3 | 1 | 1 | 1 | 0 | 0 |
| UI/UX | 1 | 1 | 0 | 0 | 0 | 0 |
| Accessibility | 1 | 0 | 1 | 0 | 0 | 0 |
| Standalone editor | 1 | 1 | 0 | 0 | 0 | 0 |
| Marketing website | 1 | 0 | 1 | 0 | 0 | 0 |
| Browser compatibility | 3 | 1 | 0 | 0 | 0 | 2 |

## Existing Automated Suite Results

- **Existing unit/integration/security scripts:** 76 total — **73 PASS**, **2 FAIL** (`verify-import-chunk-recovery.mjs`, `webcontainer-lifecycle-hardening-tests.mjs`), **1 TIMEOUT** (`fx06-tests.mjs` printed 4/4 pass then hung).
- **Existing browser E2E scripts:** 23 total — **19 PASS**, **3 FAIL** (`e2e-phase2-workbench.mjs`, `e2e-phase08-webcontainer-smoke.mjs`, `mr15-cross-browser-smoke.mjs`), **1 TIMEOUT** (`e2e-workspace-app.mjs`).
- **Remaining MR-10/11/12 runtimes:** 11 total — **10 PASS**, **1 FAIL** (`duckdb` CDN timeout).
- **WebContainer MR-07:** 1/1 **PASS**.
- **Standalone Static Editor:** 9/9 **PASS**.
- **Static Gates:** 4/4 **PASS** (`typecheck`, `lint`, `verify:deploy`, `verify:bundle`).
- **Custom Browser Core + Prod Smoke:** 17 checks — **15 PASS, 2 PARTIAL, 0 FAIL**.

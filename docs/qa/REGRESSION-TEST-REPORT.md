# GB Coder — Regression Test Report

Exact commands, exit codes, durations, and outcomes executed on commit `5924ac65` (2026-12-25).

## 1. Static Checks & Production Build

| Command | Exit | Duration | Result |
| --- | :---: | :---: | --- |
| `npm run typecheck` | `0` | — | PASS (0 errors) |
| `npx tsc --noEmit -p tsconfig.node.json` | `0` | — | PASS (0 errors) |
| `npm run lint` | `0` | `65s` | PASS (`0 errors, 132 warnings`) |
| `npm run verify:deploy` | `0` | — | PASS (7/12 functions, 11 rewrites, 7 COOP/COEP rules) |
| `git diff --check` | `0` | — | PASS |
| `npm audit --json` | `0` | — | PASS (0 vulnerabilities / 961 deps) |
| `npm --prefix apps/marketing audit --json` | `0` | — | PASS (0 vulnerabilities / 307 deps) |
| `$env:NODE_ENV='production'; npm run build` | `0` | `146,181 ms` | PASS (240 Astro pages + Vite IDE + SW) |
| `npm run verify:bundle` | `0` | — | PASS (`565.5 kB` JS / `170.8 kB` gzip; `185.5 kB` CSS) |
| `npm run audit:build-output` | `0` | `124 ms` | PASS (15/15) |

## 2. Phase 01–11A Unit & Carry-Over Verification Suites

| Script | Exit | Duration | Pass / Fail |
| --- | :---: | :---: | :---: |
| `scripts/code-history-tests.mjs` | `0` | `735 ms` | 11 / 0 |
| `scripts/phase02-offline-safety-tests.mjs` | `0` | `15,291 ms` | 10 / 0 |
| `scripts/phase03-checkpoint-tests.mjs` | `0` | `2,783 ms` | 8 / 0 |
| `scripts/phase04-timeline-tests.mjs` | `0` | `1,819 ms` | 5 / 0 |
| `scripts/phase05-responsive-tests.mjs` | `0` | `932 ms` | 4 / 0 |
| `scripts/phase06-syntax-path-tests.mjs` | `0` | `1,667 ms` | 4 / 0 |
| `scripts/phase07-multi-project-tests.mjs` | `0` | `1,188 ms` | 17 / 0 |
| `scripts/phase07b-stabilization-tests.mjs` | `0` | `2,715 ms` | 8 / 0 |
| `scripts/phase07c-advanced-tests.mjs` | `0` | `1,938 ms` | 5 / 0 |
| `scripts/phase08-audit-tests.mjs` | `0` | `777 ms` | 5 / 0 |
| `scripts/phase09-database-tests.mjs` | `0` | `1,919 ms` | 7 / 0 |
| `scripts/phase09-carryover-db-verify.mjs` | `0` | `70,025 ms` | 3 / 0 (real SQLite WASM, PGlite, DuckDB) |
| `scripts/phase10-visual-edit-tests.mjs` | `0` | `1,056 ms` | 5 / 0 |
| `scripts/phase11a-storage-offline-tests.mjs` | `0` | `7,960 ms` | 15 / 0 |
| **Subtotal** | — | — | **107 PASS / 0 FAIL (14/14 suites)** |

## 3. Core Regression & Security Suites (`task-88`)

- `audit-run-tests.mjs`: 77/0 PASS (`exit 0`)
- `backup-restore-tests.mjs`: 40/0 PASS (`exit 0`)
- `editor-persistence-tests.mjs`: 40/0 PASS (`exit 0`)
- `workspace-reliability-tests.mjs`: 25/0 PASS (`exit 0`)
- `workspace-coordination-tests.mjs`: 13/0 PASS (`exit 0`)
- `audit-autosave-concurrency.mjs`: 5/0 PASS (`exit 0`)
- `audit-package-manager-args.mjs`: 13/0 PASS (`exit 0`)
- `audit-api-byok-security.mjs`: 10/0 PASS (`exit 0`)
- `audit-sandbox-command-security.mjs`: 3/0 PASS (`exit 0`)
- `verify-byok-security-gate.mjs`: 13/0 PASS (`exit 0`)
- `phase1h-security-acceptance-tests.mjs`: 21/0 PASS (`exit 0`) — note mock IDB `store.getAll` warning
- `phase1h1-security-tests.mjs`: 33/0 PASS (`exit 0`)
- `phase5-security-hardening-tests.mjs`: 23/0 PASS (`exit 0`)
- `audit-phase00-security.mjs`: 8/0 PASS (`exit 0`)
- `audit-routes.mjs`: 11/0 PASS (`exit 0`)
- `audit-headers.mjs`: 14/0 PASS (`exit 0`)
- `audit-pwa-migration.mjs`: 11/0 PASS (`exit 0`)
- `audit-integration.mjs`: PASS (`exit 0`)
- `monaco-worker-tests.mjs`: 15/0 PASS (`exit 0`)
- `reload-recovery-tests.mjs`: 20/0 PASS (`exit 0`)
- `runtime-status-tests.mjs`: 17/0 PASS (`exit 0`)
- `project-file-integrity-tests.mjs`: 6/0 PASS (`exit 0`)
- `project-flow-regression-tests.mjs`: 18/0 PASS (`exit 0`)
- `coep-resource-tests.mjs`:
  - **Without server:** false-pass `0/0` (`exit 0`) — logged as `GB-QA-008`
  - **With live `preview-combined.mjs --port=4175`:** **`10 PASS / 5 FAIL` (`exit 1`)** — Tests 1, 3, 4, 13 tested `/` instead of `/app/`; Test 7 Unsplash image null CORP.

## 4. MR / Auth / AI / Git / Template Suites (`task-145`)

All 32 existing suites exited `0` (`scripts/phase1b-tests.mjs` missing; covered by `webcontainer-lifecycle-hardening-tests.mjs`). Notable printed counts:
- `verify-phase2-workbench.mjs`: 16/16 PASS
- `verify-phase3a-assist.mjs`: 31/31 PASS
- `verify-phase3b-tools.mjs`: 30/30 PASS
- `verify-phase3c-agent.mjs`: 36/36 PASS
- `verify-byok-provider-system.mjs`: 38/38 PASS
- `verify-multi-provider-ecosystem.mjs`: 40/40 PASS
- `verify-inception-provider.mjs`: 10/10 PASS
- `mr06-runtime-manager-tests.mjs`: 6/6 PASS
- `mr11-database-tests.mjs`: 9/9 PASS
- `mr12-compiler-tests.mjs`: 6/6 PASS
- `mr13-orchestration-tests.mjs`: 10/10 PASS
- `mr14-certification-tests.mjs`: 10/10 PASS
- Also exited `0` (`node:test` summary truncated in log): `webcontainer-lifecycle-hardening-tests.mjs`, `webcontainer-terminal-package-hardening-tests.mjs`, `framework-detection-template-tests.mjs`, `nextjs-runtime-tests.mjs`, `astro-angular-runtime-tests.mjs`, `phase1g-runtime-tests.mjs`, `auth-tests.mjs`, `phase5-auth-unit-tests.mjs`, `phase09-public-github-import-tests.mjs`, `phase10-direct-github-routes-tests.mjs`, `phase11-authenticated-github-tests.mjs`, `phase12-unified-template-registry-tests.mjs`, `mr00`–`mr05`, `local-git-tests.mjs`, `git-remote-tests.mjs`.

## 5. Real Browser Playwright E2E Suites

| Script | Run 1 Exit | Run 1 Result | Re-run | Duration |
| --- | :---: | --- | --- | :---: |
| `e2e-code-history.mjs` | `0` | 6/6 PASS | — | `63,930 ms` |
| `e2e-phase02-offline.mjs` | `0` | 6/6 PASS | — | `13,673 ms` |
| `e2e-phase03-checkpoints.mjs` | `0` | 5/5 PASS | — | `23,395 ms` |
| `e2e-phase04-timeline.mjs` | `0` | 8/8 PASS | — | `51,524 ms` |
| `e2e-phase05-responsive.mjs` | `0` | 9/9 PASS | — | `12,939 ms` |
| `e2e-phase06-syntax.mjs` | `0` | 6/6 PASS | — | `12,789 ms` |
| `e2e-phase07-multi-project.mjs` | `0` | PASS | — | `6,515 ms` |
| `e2e-phase07b-stabilization.mjs` | `0` | 4/4 PASS | — | `7,003 ms` |
| `e2e-phase07c-advanced.mjs` | **`1`** | 5/5 checks PASS, **FAIL** `Canceled` `pageerror` | Re-run: PASS (5/5) | `8,098 ms` |
| `e2e-phase08-audit.mjs` | `0` | 4/4 PASS | — | `11,498 ms` |
| `e2e-phase09-database.mjs` | `0` | 8/8 PASS | — | `10,958 ms` |
| `e2e-phase10-visual-edit.mjs` | `0` | 9/9 PASS | — | `11,795 ms` |
| `e2e-phase11a-storage-offline.mjs` | **`1`** | 6/9 checks PASS, **FAIL** `time-machine-modal` timeout | Re-run: PASS (9/9) | `25,113 ms` |
| `qa-independent-browser-audit.mjs` | `0` | PASS (headers, cold offline, perf, viewports, baseline 0 errors) | — | `66,000 ms` |
| `qa-phase11a-monaco-bug-repro.mjs` | `1` | Test 1 **CONFIRMED `GB-QA-001`**; Test 2 selector blocked | — | `54,000 ms` |

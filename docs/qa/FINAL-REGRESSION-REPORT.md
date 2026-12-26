# GB Coder — Final Regression Report

Build ID: `ed-ef573ad9` | Commit: `02dc9448` | Branch: `main` | Audit Date: `2026-12-26`.

## 1. Static, Deployment, Security & COEP Gates

| Gate / Command | Exit | Duration | Result |
| --- | :---: | :---: | --- |
| `npm run typecheck` | `0` | `36,304 ms` | `0` errors |
| `npx tsc --noEmit -p tsconfig.node.json` | `0` | `6,306 ms` | `0` errors |
| `npm run lint` | `0` | `39,070 ms` | `0` errors, `0` warnings |
| `npx eslint . -f json` | `0` | `36,514 ms` | `errors: 0, warnings: 0` |
| `npm run verify:deploy` | `0` | `1,652 ms` | PASS |
| `npm run build` (no manual `NODE_OPTIONS`) | `0` | `128,992 ms` | PASS (`dist/build-manifest.json` `127,681 ms`) |
| `npm run verify:bundle` | `0` | `1,155 ms` | `571.0 kB` / `172.7 kB` gz JS; `187.3 kB` / `35.9 kB` gz CSS |
| `npm run audit:build-output` | `0` | `1,066 ms` | `15/15 PASS` |
| `npm run audit:routes` | `0` | `1,283 ms` | PASS (`12` pass lines) |
| `npm run audit:headers` | `0` | `1,341 ms` | PASS (`15` pass lines) |
| `npm run audit:pwa-migration` | `0` | `874 ms` | PASS (`12` pass lines) |
| `npm run audit:package-manager` | `0` | `1,846 ms` | PASS |
| `npm run audit:autosave-concurrency` | `0` | `1,900 ms` | PASS |
| `git diff --check` | `0` | `142 ms` | Clean |
| `npm audit --json` | `1` | `29,927 ms` | `0` info, `0` low, `1` mod, `1` high, `0` crit (`2` total) |
| `npm audit --omit=dev --json` | `1` | `13,305 ms` | `0` info, `0` low, `1` mod, `1` high, `0` crit (`2` total) |
| `npm --prefix apps/marketing audit --json` | `0` | `3,404 ms` | `0` vulnerabilities |
| `node scripts/coep-resource-tests.mjs` (negative, no server) | `1` | `650 ms` | Expected fail-closed (`0/12` executed) |
| `TEST_URL=http://127.0.0.1:4175 node scripts/coep-resource-tests.mjs` (positive) | `0` | `~15,000 ms` | **`12/12 PASS`** |

## 2. Automated Unit / Integration Suites (`52/52 PASS`, `0` Failures)

`project-flow-regression` (`18/18`), `project-file-integrity` (`6/6`), `editor-persistence` (`40/40`), `workspace-reliability` (`25/25`), `workspace-coordination` (`13/13`), `verify-phase2-workbench` (`16/16`), `backup-restore` (`40/40`), `code-history` (`11/11`), `phase02-offline-safety` (`10/10`), `phase03-checkpoint` (`8/8`), `phase04-timeline` (`5/5`), `phase05-responsive` (`4/4`), `phase06-syntax-path` (`4/4`), `phase07-collections` (`8/8`), `phase07-multi-project` (`17/17`), `phase07b-stabilization` (`8/8`), `phase07c-advanced` (`5/5`), `phase08-audit` (`5/5`), `phase09-database` (`9/9`), `phase09-public-github-import` (`8/8`), `phase10-direct-github-routes` (`12/12`), `phase10-visual-edit` (`5/5`), `phase11-authenticated-github` (`10` pass lines, `EXIT=0`), `phase11a-storage-offline` (`15/15`), `phase12-unified-template-registry` (`7/7`), `local-git` (`15` pass lines / `G01-G14`, `EXIT=0`), `git-remote` (`20` pass lines / `P01-P06`, `EXIT=0`), `auth-tests` (`86/86`), `phase5-auth-unit` (`25/25`), `phase5-security-hardening` (`23/23`), `verify-phase3a-assist` (`31/31`), `verify-phase3b-tools` (`30/30`), `verify-phase3c-agent` (`36/36`), `verify-byok-provider-system` (`38/38`), `verify-byok-security-gate` (`13/13`), `audit-api-byok-security` (`10/10`), `audit-sandbox-command-security` (`3/3`), `audit-phase00-security` (`8/8`), `mr00` (`10/10`), `mr01` (`7/7`), `mr02` (`8/8`), `mr03` (`6/6`), `mr04` (`5/5`), `mr05` (`5/5`), `mr06` (`6/6`), `mr11` (`9/9`), `mr12` (`6/6`), `mr13` (`10/10`), `webcontainer-lifecycle-hardening` (`12/12`), `webcontainer-terminal-package-hardening` (`20/20`), `framework-detection-template` (`30/30`), `reload-recovery` (`20/20`).

## 3. Real-Browser E2E Results (Batch A + Batch B + Repeated)

### Batch A (`10/11 PASS`)
| Script | Exit | Duration | Result |
| --- | :---: | :---: | --- |
| `scripts/monaco-worker-tests.mjs` | `0` | `52,569 ms` | `15/15 PASS` |
| `scripts/e2e-code-history.mjs` | `0` | `42,142 ms` | `6/6 PASS` |
| `scripts/e2e-phase02-offline.mjs` | `0` | `20,804 ms` | `6/6 PASS` |
| `scripts/e2e-phase03-checkpoints.mjs` | `0` | `26,605 ms` | `5/5 PASS` |
| `scripts/e2e-phase04-timeline.mjs` | `1` | `14,599 ms` | **FAIL line 313 (`GB-QA-019`)** — autosave disabled *after* `page.reload()` |
| `scripts/e2e-phase07-multi-project.mjs` | `0` | `8,337 ms` | PASS (`0` pageerrors) |
| `scripts/e2e-phase07b-stabilization.mjs` | `0` | `7,133 ms` | `4/4 PASS` |
| `scripts/e2e-phase07c-advanced.mjs` | `0` | `9,383 ms` | `5/5 PASS` |
| `scripts/e2e-phase08-audit.mjs` | `0` | `8,525 ms` | `4/4 PASS` |
| `scripts/e2e-phase10-visual-edit.mjs` | `0` | `14,157 ms` | `9/9 PASS` |
| `scripts/e2e-phase11a-storage-offline.mjs` | `0` | `52,561 ms` | `9/9 PASS` |

### Batch B (`16/18 PASS`)
| Script | Exit | Duration | Result |
| --- | :---: | :---: | --- |
| `scripts/qa-fix-01-duckdb-browser-verify.mjs` | `0` | `38,709 ms` | `6/6 PASS` (real DuckDB WASM) |
| `scripts/qa-fix-02-verify.mjs` | `0` | `25,694 ms` | PASS |
| `scripts/qa-fix-03-verify.mjs` | `0` | `4,489 ms` | PASS |
| `scripts/qa-fix-04-verify.mjs` | `0` | `41,038 ms` | PASS (`ed-ef573ad9`) |
| `scripts/qa-fix-05-verify.mjs` | `0` | `18,346 ms` | PASS (`36` rows, `0` pageerrors) |
| `scripts/qa-fix-06-verify.mjs` | `0` | `9,541 ms` | PASS (contrast `14.85`/`14.36`/`6.11`, CDP 200%) |
| `scripts/qa-followup-01-verify.mjs` | `0` | `16,226 ms` | Unit `7/7` + A–G PASS |
| `scripts/qa-followup-02-verify.mjs` | `0` | `14,319 ms` | Unit `5/5` + A–E PASS |
| `scripts/qa-followup-03a-verify.mjs` | `0` | `22,976 ms` | Unit `4/4` + A–E PASS |
| `scripts/qa-followup-04-verify.mjs` | `0` | `116,356 ms` | `5/5` lifecycle + Scenario E offline (`pageErrors=0`) |
| `scripts/qa-followup-04b-verify.mjs` | `0` | `15,494 ms` | `4/4 PASS` |
| `scripts/e2e-phase05-responsive.mjs` | `0` | `15,373 ms` | `9/9 PASS` |
| `scripts/e2e-phase05-theme.mjs` | `0` | `29,395 ms` | `10/10 PASS` |
| `scripts/e2e-phase06-dashboard.mjs` | `1` | `66,058 ms` | **FAIL line 248 (`GB-QA-020`)** — `workspace-restore-prompt` intercepts `Delete` |
| `scripts/e2e-phase06-syntax.mjs` | `0` | `14,842 ms` | `6/6 PASS` |
| `scripts/e2e-phase07-collections.mjs` | `0` | `33,619 ms` | `8/8 PASS` |
| `scripts/e2e-phase09-database.mjs` | `0` | `11,821 ms` | `8/8 PASS` (real SQLite WASM) |
| `scripts/e2e-project-flow.mjs` | killed | timeout | Obsolete `new-project-style-*` selectors + WebContainer npm startup |

### Repeated Stress Runs in Final Audit (plus cross-browser & 6×2 matrix)
- `e2e-phase09-database.mjs` x5: **`5/5 PASS`** (`13.3s`, `17.2s`, `12.8s`, `15.1s`, `20.9s`)
- `AUTOSAVE_RAPID_5X`: **`5/5 PASS`** (`0` pageerrors)
- `qa-followup-04-verify.mjs` built-in 5x lifecycle: **`5/5 PASS`** (`0` pageerrors)
- 6×2 Responsive & Theme Matrix: **`12/12 PASS`** (`0` overflow, `0` pageerrors)
- Cross-browser: Chromium `151.0.7922.34` **PASS**; Firefox `153.0` & WebKit `26.5` **BLOCKED BY ENV PROXY** (`400`/`403`)

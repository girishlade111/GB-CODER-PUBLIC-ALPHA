# GB Coder — Final Bug Register

All historical findings (`GB-QA-001` through `GB-QA-014`) were independently reverified against clean build `ed-ef573ad9` (commit `02dc9448`). Zero original bugs reopened.

## 1. Original Audit Bug Regression (`14/14` Fixed & Verified)

| Bug ID | Orig. Sev. | Original Issue | Remediation Verified Against `ed-ef573ad9` | Status |
| --- | :---: | --- | --- | :---: |
| `GB-QA-001` | P1 | Offline readiness false-positive `READY` for Monaco | `qa-fix-02-verify.mjs` E2E + `qa-followup-04` Scenario E + `e2e-phase11a` `9/9` | **FIXED AND VERIFIED** |
| `GB-QA-002` | P1 | DuckDB Parquet filename SQL injection | `qa-fix-01-duckdb-browser-verify.mjs` Tests 1–5 (`EXIT=0`, real DuckDB WASM) | **FIXED AND VERIFIED** |
| `GB-QA-003` | P1 | Database cross-project ownership gap | `qa-fix-01-duckdb-browser-verify.mjs` Test 6 + `e2e-phase09-database` `5/5` | **FIXED AND VERIFIED** |
| `GB-QA-004` | P2 | `PreviewSharePage` `</script>` breakout | `qa-fix-02-verify.mjs` Unit & E2E (`sandbox="allow-scripts"`, escaped) | **FIXED AND VERIFIED** |
| `GB-QA-005` | P2 | Shared preview `?fork=` targeted `/` | `qa-fix-02-verify.mjs` E2E (`/app/?fork=TEST1234` verified) | **FIXED AND VERIFIED** |
| `GB-QA-006` | P2 | `CodeHistoryPage` AI Operations tab hardcoded `[]` | `qa-followup-01-verify.mjs` Unit `7/7` + Scenarios A–G (incl. offline) | **FIXED AND VERIFIED** |
| `GB-QA-007` | P2 | Intermittent Monaco `Canceled` error on switch | `monaco-editor@0.58.0` + `occurrencesHighlight: 'singleFile'`; `qa-followup-04` `5/5` + `e2e-phase07c` `5/5` | **FIXED AND VERIFIED** |
| `GB-QA-008` | P2 | Outdated `coep-resource-tests.mjs` | Negative preflight `EXIT=1` (`0/12`); positive **`12/12 PASS`** on `:4175` | **FIXED AND VERIFIED** |
| `GB-QA-009` | P2 | CodePen/JSFiddle skipped secret scan | `qa-fix-02-verify.mjs` Unit `GB-QA-009` PASS | **FIXED AND VERIFIED** |
| `GB-QA-010` | P3 | Database read-only mutating `PRAGMA` bypass | `qa-fix-03-verify.mjs` Unit `GB-QA-010` (`14` blocked, `11` allowed) | **FIXED AND VERIFIED** |
| `GB-QA-011` | P3 | Backup crypto deep-key/Base64 hardening | `qa-fix-03-verify.mjs` Unit `GB-QA-011` + `backup-restore-tests` `40/40` | **FIXED AND VERIFIED** |
| `GB-QA-012` | P3 | Auditor `ev.source` validation | `qa-fix-03-verify.mjs` E2E `GB-QA-012` + `e2e-phase08-audit` `4/4` | **FIXED AND VERIFIED** |
| `GB-QA-013` | P3 | 390px header clip | `qa-fix-05` `36` matrix rows + 6×2 responsive matrix (`0` overflow) | **FIXED AND VERIFIED** |
| `GB-QA-014` | P3 | Native `<select>`, a11y gaps, ESLint warnings | `eslint . -f json` `0` errors / `0` warnings; `qa-fix-05`, `qa-fix-06`, `qa-followup-02/03a` all PASS | **FIXED AND VERIFIED** |

## 2. Post-Audit Fixed Findings

- `GB-QA-017` (P1, FIXED AND VERIFIED): `VSCodeMode.tsx` `persistWorkspaceNow` save-pipeline race — reverified via `e2e-phase11a` `9/9`, `editor-persistence` `40/40`, `5/5` immediate `Ctrl+S` (04C), and `5/5` rapid autosave.
- `GB-QA-018` (P2, FIXED AND VERIFIED): Cold offline JS/TS `ts.worker` `: Event` `pageerror`s — reverified via `qa-followup-04` Scenario E (`pageErrors=0`) and `qa-followup-04b` E2E 4 (`decs=6`, `0` pageerrors).

## 3. Active / Open / Mitigated Findings

### `GB-QA-015` — Vendored `dompurify@3.4.17` Advisories (`P1 HIGH`, Upstream Blocked)
- **Affected:** `F-CORE-04` (`monaco-editor@0.58.0` vendored `esm/vs/base/browser/dompurify/dompurify.js`, 84,402 chars).
- **Advisories:** `GHSA-qm7q-q8h9-jg8q` (moderate, CVSS `6.1`, `<3.4.18`), `GHSA-hrxw-jjj6-2g2j` (high, `<3.5.0`).
- **Actual exposure:** `SAFE_FOR_TEMPLATES` defaults to `false`, is never passed by `domSanitize.js` (only importer) or GB Coder `src/`, and `<form>` is omitted from `basicMarkupHtmlTags`. Hover & completion XSS fixtures pass.
- **Status:** **BLOCKED BY UPSTREAM — CONFIGURATION NOT OBSERVED** (no owner risk acceptance granted).

### `GB-QA-016` — Monaco `0.56.0`–`0.58.0` HTML `LineTokens` Defect (`P2 MEDIUM`, Mitigated)
- **Affected:** `F-CORE-04` (HTML editing under rapid `Ctrl+A` + `<` replacement).
- **Mitigation:** HTML-only `autoSurround: 'never'` in `WorkbenchEditorArea.tsx` & `CodeEditor.tsx`; preserves syntax highlighting, `occurrencesHighlight: 'singleFile'`, `<` completion, auto-closing brackets, and non-HTML `autoSurround`.
- **Evidence:** `e2e-phase02-offline.mjs` passes (`EXIT=0`, `0` `LineTokens` errors).
- **Status:** **MITIGATED IN APPLICATION — UPSTREAM BUG REMAINS**.

### `GB-QA-020` — `workspace-restore-prompt` Intercepts Dashboard Card Delete Clicks (`P2 MEDIUM`, **NEW**)
- **Affected:** `F-CORE-01` (Project Dashboard & Navigation).
- **Environment:** Production build `ed-ef573ad9`, Chromium `151.0.7922.34`.
- **Reproduction:** Run `node scripts/e2e-phase06-dashboard.mjs` (or open dashboard with a previous workspace session active and open the kebab menu on a bottom-right project card).
- **Expected:** Clicking `Delete` inside `project-menu-*` opens the delete confirmation dialog.
- **Actual:** `<div role="region" data-testid="workspace-restore-prompt" class="fixed bottom-4 right-4 z-[9000] ...">` intercepts pointer events on the `Delete` button (`Timeout 30000ms exceeded` at `scripts/e2e-phase06-dashboard.mjs:248`).
- **Root cause:** Fixed bottom-right toast shares `z-[9000]` stacking region with dashboard card dropdown menus positioned near the bottom-right corner.
- **Recommended remediation:** Raise card context menu `z-index` above `workspace-restore-prompt` (or portal it at `z-index` matching `VscSelect` `100010`) and/or allow dismissing the prompt when opening a menu.
- **Release impact:** Non-destructive UX friction (user can dismiss the restore prompt first).

### `GB-QA-019` — `e2e-phase04-timeline.mjs` Sets Autosave Flag After Reload (`P3 LOW`, **NEW**, Test Script)
- **Affected:** `F-P04-01` verification script (`scripts/e2e-phase04-timeline.mjs:221-223`).
- **Reproduction:** Run `node scripts/e2e-phase04-timeline.mjs` under moderate CPU load (reproduced in Batch A).
- **Expected:** `localStorage.setItem('gb-coder-autosave-enabled', 'false')` runs before `page.reload()` so `App.tsx`'s `useLocalStorage` mounts with `autoSaveEnabled = false`.
- **Actual:** `localStorage.setItem` executes on line `223` *after* `page.reload()` on line `221`, leaving `autoSaveEnabled = true` in React state and flushing `// unsaved script edit` to IndexedDB during `index.html` restore (line `313` assertion failed).
- **Recommended remediation:** Move `localStorage.setItem('gb-coder-autosave-enabled', 'false')` before `page.reload()` (or use `page.addInitScript`).
- **Release impact:** None (test ordering defect only; product autosave behaves as designed).

## 4. Non-Blocking Observations
- On `320x568` (`ide-320x568-dark.png`), the `App shell cached for offline use.` toast temporarily overlaps the bottom activity bar until dismissed.
- `scripts/e2e-project-flow.mjs` references obsolete `new-project-style-plain`/`new-project-style-vscode` selectors and attempts live WebContainer startup.
- Future roadmap (not defects): Issue `#63` engine-level read-only SQL enforcement; optional retirement of legacy `SessionManager.tsx` / `sessionDataService.ts`; Phase 11B `#91` and `#69`.

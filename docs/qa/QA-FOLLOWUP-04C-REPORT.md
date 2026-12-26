# QA-FOLLOWUP-04C — Upstream Dependency Risk Resolution & Final QA Readiness Report

## 1. Executive Summary

- **Recommendation:** **`READY FOR FINAL COMPREHENSIVE QA AUDIT — WITH DOCUMENTED UPSTREAM BLOCKERS`**
  *(Note: This recommendation does NOT constitute security approval, release approval, owner risk acceptance, or authorization to start Phase 11B.)*
- **Original reported QA bugs:** `14/14` fixed and verified (`0` partially fixed, `0` open).
- **Post-audit bugs & findings:**
  - `GB-QA-015` (HIGH): **`BLOCKED BY UPSTREAM — CONFIGURATION NOT OBSERVED`** (`dompurify@3.4.17` vendored in `monaco-editor@0.58.0` and `0.59.0-dev-20261226`).
  - `GB-QA-016` (MEDIUM): **`MITIGATED IN APPLICATION — UPSTREAM BUG REMAINS`** (HTML-only `autoSurround: 'never'` eliminates both `LineTokens` `pageerror`s and trailing `>` text corruption; `e2e-phase02-offline.mjs` improved `0/5` -> **`5/5 PASS`**).
  - `GB-QA-017` (HIGH): **`FIXED AND VERIFIED`** (save-pipeline race verified by `5/5` immediate zero-delay `Ctrl+S` stress runs + `e2e-phase11a` + `e2e-phase07c`).
  - `GB-QA-018` (MEDIUM): **`FIXED AND VERIFIED`** (5-state offline JS/TS capability matrix confirmed textual vs semantic distinction; `optionalMissing=4` reconciled; reconnect reload limitation documented in UI).
  - Phase 03 offline checkpoints (`e2e-phase03-checkpoints.mjs`): **`5/5 PASS`** (`EXIT=0`, `0` pageerrors).
  - Accessibility verification (`qa-fix-05-verify.mjs`): **`3/3 PASS`** (`EXIT=0`, `36` matrix rows, `0` pageerrors).
- **Build & static gates:** `0` TypeScript errors (app & node), `0` ESLint errors, `0` ESLint warnings, `npm run build` `EXIT=0` without manual `NODE_OPTIONS`, `npm run verify:bundle` `EXIT=0`, `npm run audit:build-output` `15/15 PASS`, `git diff --check` `EXIT=0`.

## 2. Current Repository Baseline

- **Branch:** `main`
- **Starting commit (04C):** `ba95bffe` (`docs(qa): add bug register and QA followup 04B report and results`)
- **Previous observed commit:** `df7fe8ec`
- **Build commit:** `1f230ef4` (`feat: add CodeEditor, WorkbenchEditorArea, and offline readiness service`)
- **Latest observed workspace auto-commit:** `afc24ab8` (no manual `git commit`, `push`, `merge`, or `deploy` executed)
- **Tooling:** Node.js `v26.4.0`, npm `11.17.0`
- **Dependency tree (`npm ls monaco-editor @monaco-editor/react dompurify`):**
  - `monaco-editor@0.58.0` (`latest` dist-tag; `next` is `0.59.0-dev-20261226`, which also pins `dompurify: "3.4.17"`)
  - `@monaco-editor/react@4.7.0` (`monaco-editor@0.58.0 deduped`)
  - `dompurify@3.4.17` (latest npm `dompurify` is `3.5.2`)
- **Previous bundle manifest (04B):** `ed-1d3a5f7e` (`74` req / `1` opt)
- **Current bundle manifest (04C):** `ed-ef573ad9` (`74` req / `1` opt, `0` missing)

## 3. GB-QA-015 Advisory Verification

Authoritative live `npm audit --omit=dev --json` (`EXIT=1`):
- `GHSA-qm7q-q8h9-jg8q` (moderate, CVSS `6.1`, `CWE-79`/`CWE-1336`, range `<3.4.18`): *DOMPurify: SAFE_FOR_TEMPLATES bypass: template expressions reassemble when sanitized output is reparsed (nested `<form>` and orphaned end tags)*.
- `GHSA-hrxw-jjj6-2g2j` (high, range `<3.5.0`): *DOMPurify SAFE_FOR_TEMPLATES bypass: nested `<form>` makes a template expression reassemble when sanitized output is reparsed*.
- `monaco-editor` flagged moderate for `>=0.54.0-dev-20250909` via `dompurify`.
- npm's only suggested `fixAvailable` is a SemVer-major downgrade to `monaco-editor@0.53.0` (which reintroduces the `WordHighlighter` `Canceled` defect).

## 4. Vendored Dependency Exposure Assessment

Independent source + production-bundle inspection:
- **Vendored vs npm package:** `node_modules/dompurify/dist/purify.es.mjs` (`85,818 B`, `3.4.17`) is **not** imported by Monaco's ESM build. Monaco executes its own vendored copy at `node_modules/monaco-editor/esm/vs/base/browser/dompurify/dompurify.js` (`84,402` chars, header: `/*! @license DOMPurify 3.4.17 ... */`).
- **Single importer / caller:** `node_modules/monaco-editor/esm/vs/base/browser/domSanitize.js` is the only file in `monaco-editor/esm/vs` importing `dompurify.js`, with a single `.sanitize()` call at line 267 (`sanitizeSurvivingStalePolicy`).
- **Configuration immutability:** `defaultDomPurifyConfig` (`Object.freeze`) defines only `ALLOWED_TAGS`, `ALLOWED_ATTR`, and `ALLOW_UNKNOWN_PROTOCOLS: true`. `doSanitizeHtml` clones only that object and overrides only `ALLOWED_TAGS`, `ALLOWED_ATTR`, and `RETURN_DOM_FRAGMENT` / `RETURN_TRUSTED_TYPE`. No caller or untrusted input can set `SAFE_FOR_TEMPLATES`.
- **`<form>` excluded:** `form` is not present in `basicMarkupHtmlTags`.
- **GB Coder `src/`:** Zero direct `dompurify` or `SAFE_FOR_TEMPLATES` references.
- **Production bundle:** `editor.main-BQeq-g5W.js` is the only emitted JS file containing `SAFE_FOR_TEMPLATES`, with exactly one occurrence: `cd=H.SAFE_FOR_TEMPLATES||!1`.
- **Security regression tests:**
  - Hover documentation (`qa-followup-04b-verify.mjs` E2E 3): `shown=true, xss=false, script=false, onerror=false, remoteImg=false`.
  - Completion documentation (harmless `<script>` + `onerror` + remote `<img>` fixture in `final-04c-checks.mjs`): `scriptRan=false, hasScriptTag=false, hasOnerror=false`, `PAGE_ERRORS: []`.
- **Final status:** **`BLOCKED BY UPSTREAM — CONFIGURATION NOT OBSERVED`**.

## 5. Safe Dependency Remediation Options

Because Monaco vendors `dompurify.js` directly inside its ESM tree, an `npm` `overrides` entry alone would falsely silence `npm audit` while shipping vulnerable `3.4.17` source code. See Section 17 for the full owner decision matrix.

## 6. GB-QA-016 Isolated Reproduction

Exact stack trace captured from `scripts/e2e-phase02-offline.mjs` against `editor.main`:
1. `new LineTokens` (`lineTokens.js:64`) <- `getTokens` <- `getLineTokens` <- `getWordUntilPosition` <- `new CompletionContext` <- `_refilterCompletionItems`.
2. `new LineTokens` (`lineTokens.js:64`) <- `getTokens` <- `getLineTokens` <- `getWordAtPosition`.

Pure-Monaco `0.58.0` matrix (isolated `esbuild` bundle, zero React/GB Coder):
- Normal typing (60ms) and rapid typing (0ms, no `Ctrl+A`): `0` `LineTokens` errors.
- `Ctrl+A` + `<!-- ... -->` (default): trailing `>` wrap corruption (`<!-- PHASE02_OFFLINE_UI_EDIT_OK -->>`).
- `Ctrl+A` + single char `<` (default): wrapped selection (`<<!doctype html>...`).
- `Ctrl+A` + `<!-- ... -->` (`autoSurround: 'never'`): exact `<!-- PHASE02_OFFLINE_UI_EDIT_OK -->`.

## 7. Application Compatibility Mitigation Results

Probed scoped HTML-only Monaco options inside the real GB Coder production build (`index.html`, `Ctrl+A` + `keyboard.type('<!-- PHASE02_OFFLINE_UI_EDIT_OK -->', { delay: 0 })`):

| HTML-Only Option | `LineTokens` Errors | Resulting Text | `<` Auto-Suggest | Auto-Closing Brackets |
| --- | :---: | --- | :---: | :---: |
| `default (none)` | `2` | `<!-- PHASE02_OFFLINE_UI_EDIT_OK -->>` (corrupted) | On | On |
| **`autoSurround: 'never'`** | **`0`** | **`<!-- PHASE02_OFFLINE_UI_EDIT_OK -->`** (exact) | **On** | **On** |
| `autoClosingBrackets: 'never'` | `0` | `<!-- PHASE02_OFFLINE_UI_EDIT_OK -->>` (corrupted) | On | Off |
| `suggestOnTriggerCharacters: false` | `0` | `<!-- PHASE02_OFFLINE_UI_EDIT_OK -->>` (corrupted) | Off | On |

Applied HTML-only `autoSurround: 'never'` in `src/components/workbench/WorkbenchEditorArea.tsx` and `src/components/CodeEditor.tsx`. Verified live in production build:
- `HTML_OPTS`: `{"autoSurround":"never","suggestOnTriggerCharacters":true,"occurrencesHighlight":"singleFile"}`.
- Manual `Ctrl+Space` completion in HTML (`<di`): `4` rows returned.
- All non-HTML languages keep default `autoSurround`.
- **`scripts/e2e-phase02-offline.mjs`: `5/5 PASS` (`EXIT=0`, `0` `LineTokens` errors)** — up from `0/5` in 04B.
- **Status:** **`MITIGATED IN APPLICATION — UPSTREAM BUG REMAINS`**.

## 8. Checkpoint Reliability Results

- `scripts/e2e-phase03-checkpoints.mjs`: **`5/5 consecutive runs PASS`** (`EXIT=0`, `0` pageerrors):
  - Run 1: `26,670 ms` (`EXIT=0`)
  - Run 2: `26,398 ms` (`EXIT=0`)
  - Run 3: `26,043 ms` (`EXIT=0`)
  - Run 4: `33,052 ms` (`EXIT=0`)
  - Run 5: `27,836 ms` (`EXIT=0`)
- All 5 functional checks (settings persistence, encrypted backup wrong-passphrase + restore, offline UI edit/save/reload, two-build SW update postpone, Time Machine create/diff/cancel/restore + isolation) passed consistently. The earlier single batch-1 run (`4` `Event` pageerrors in `04B`) did not reproduce across 6 subsequent runs (trace + 5x consecutive).

## 9. Accessibility Reliability Results

- Inspected `src/components/ui/vscPrimitives.tsx` (`VscSelect`): portal positioning sets `visibility: 'hidden'` -> `useLayoutEffect` positions listbox -> `visibility: 'visible'`; keyboard handlers (`ArrowDown`/`ArrowUp`/`Home`/`End`/`Enter`/`Space`/`Escape`/typeahead) and `aria-expanded`/`aria-controls`/`aria-activedescendant` are implemented cleanly.
- `scripts/qa-fix-05-verify.mjs`: **`3/3 consecutive runs PASS`** (`EXIT=0`, `36` matrix rows, `0` pageerrors):
  - Run 1: `18,671 ms` (`EXIT=0`)
  - Run 2: `17,599 ms` (`EXIT=0`)
  - Run 3: `18,520 ms` (`EXIT=0`)
- No accessibility assertions were weakened; no speculative edit to `VscSelect` was made because the earlier batch-2 timeout did not reproduce.

## 10. Offline JS/TS Capability Matrix

Measured live in Chromium against production `dist/` with a TypeScript file (`const metricVal: number = 1; const badVal: number = "oops"; ...`):

| State | Syntax Tokens | Word HL Decorations | HL Class Kinds (Proof) | Diagnostics | `ts.worker` Responded | `modeCfg.diagnostics` | `Ctrl+Space` Suggest Items | Notes |
| --- | :---: | :---: | --- | :---: | :---: | :---: | :---: | --- |
| 1. Fresh online | `45` | `0` (before move) | `[]` | `0` | **`true`** | `true` | `12` | `pageErrors: []` |
| 2. Cold offline (no `ts.worker`) | `45` | `6` | **`wordHighlightText` only (textual fallback)** | `0` | **`false`** | `false` | `9` (local words) | Real UI Scenario E: `pageErrors: []` (`1` `Event` error in synthetic probe only because probe called `getTypeScriptWorker()` directly) |
| 3. Prepared offline (`optional-ts-worker` cached) | `45` | `6` | **`wordHighlightStrong` + `wordHighlightText` (semantic)** | **`1`** (`Type 'string' is not assignable to type 'number'.`) | **`true`** | `true` | **`12`** | `pageErrors: []`; `typescript-compiler` remains separate optional asset |
| 4. Reconnected (no reload) | `45` | `6` | `wordHighlightText` | `0` | `true` | `true` | `9` | `tsMode.js` reads `modeConfiguration` once at setup; reload required to restore semantic providers |
| 5. Reloaded after reconnect | `45` | `0` | `[]` | `0` | **`true`** | `true` | **`12`** | `pageErrors: []`, `failedCount: 0` |

- **Reconciling `optionalMissing=4` vs manifest `1` optional asset:** `offline-editor-manifest.json` accurately lists exactly **`1`** optional asset (`/app/assets/ts.worker-EvVGIxej.js`). In `scripts/qa-followup-04-verify.mjs` line 654, `optionalMissing` counted **failed HTTP request events** (`HEAD ts.worker` + `GET typescript-compiler` across initial offline load and offline reload = `4` events), not 4 manifest entries.
- **UI accuracy improvement:** Updated `edit.limitations` in `src/services/offline/offlineReadinessService.ts` to state explicitly that basic editing, syntax highlighting, and textual word highlighting work offline, and that reloading after reconnecting re-enables semantic JS/TS features if started cold offline without the optional worker.

## 11. GB-QA-017 Save Race Regression Results

- **5x immediate zero-delay `Ctrl+S` stress test** (autosave `false`, real keyboard `Control+A` + `keyboard.type(48-char marker)` + immediate `Control+S` with zero sleep):
  - Iter 1: `ok=true` (`48/48`)
  - Iter 2: `ok=true` (`48/48`)
  - Iter 3: `ok=true` (`48/48`)
  - Iter 4: `ok=true` (`48/48`)
  - Iter 5: `ok=true` (`48/48`)
  - `PAGE_ERRORS: []`
- `scripts/editor-persistence-tests.mjs`: `40/40 PASS` (`13,457 ms`, `EXIT=0`)
- `scripts/workspace-reliability-tests.mjs`: `25/25 PASS` (`6,115 ms`, `EXIT=0`)
- `scripts/workspace-coordination-tests.mjs`: `13/13 PASS` (`1,055 ms`, `EXIT=0`)
- `scripts/e2e-phase11a-storage-offline.mjs`: `9/9 PASS` (`47,867 ms`, `EXIT=0`)
- `scripts/e2e-phase07c-advanced.mjs`: `5/5 PASS` (`6,686 ms`, `EXIT=0`)

## 12. Automated and Browser Test Results

All executed sequentially against final build `ed-ef573ad9`:

| Suite | Exit | Duration | Result |
| --- | :---: | :---: | --- |
| `scripts/editor-persistence-tests.mjs` | `0` | `13,457 ms` | `40/40 PASS` |
| `scripts/workspace-reliability-tests.mjs` | `0` | `6,115 ms` | `25/25 PASS` |
| `scripts/workspace-coordination-tests.mjs` | `0` | `1,055 ms` | `13/13 PASS` |
| `scripts/qa-followup-04-verify.mjs` | `0` | `74,972 ms` | `5/5` lifecycle + Scenario E offline (`pageErrors=0`, `syntaxTokens=48`, `jsOptionalTsWorkerHl=6`, `optionalMissing=4`) |
| `scripts/qa-followup-04b-verify.mjs` | `0` | `8,088 ms` | `4/4 PASS` |
| `scripts/monaco-worker-tests.mjs` | `0` | `33,251 ms` | `15/15 PASS` |
| `scripts/e2e-phase02-offline.mjs` (x5) | `0` (all 5) | `19.6s–34.2s` | **`5/5 PASS`** (`0` `LineTokens` errors) |
| `scripts/e2e-phase03-checkpoints.mjs` (x5) | `0` (all 5) | `26.0s–33.1s` | **`5/5 PASS`** (`0` pageerrors) |
| `scripts/e2e-phase04-timeline.mjs` | `0` | `53,036 ms` | `8+4B PASS` |
| `scripts/e2e-phase07c-advanced.mjs` | `0` | `6,686 ms` | `5/5 PASS` |
| `scripts/e2e-phase11a-storage-offline.mjs` | `0` | `47,867 ms` | `9/9 PASS` |
| `scripts/qa-fix-05-verify.mjs` (x3) | `0` (all 3) | `17.6s–18.7s` | **`3/3 PASS`** (`36` matrix rows, `0` pageerrors) |
| `scripts/qa-followup-01-verify.mjs` | `0` | `11,555 ms` | Unit `7/7` + Scenarios A–G PASS |
| `scripts/qa-followup-03a-verify.mjs` | `0` | `16,375 ms` | Unit `4/4` + Scenarios A–E PASS |

## 13. Repeated Stress Test Results

| Suite | Runs | Passed | Failed | Notes |
| --- | :---: | :---: | :---: | --- |
| `e2e-phase02-offline.mjs` | `5` | `5` | `0` | Mitigated via HTML-only `autoSurround: 'never'` |
| `e2e-phase03-checkpoints.mjs` | `5` | `5` | `0` | `0` `Event` pageerrors across all 5 runs |
| `qa-fix-05-verify.mjs` | `3` | `3` | `0` | `36` matrix rows, `0` pageerrors |
| `qa-followup-04-verify.mjs` | `5` | `5` | `0` | Plus Scenario E offline `pageErrors=0` |
| Immediate zero-delay `Ctrl+S` stress | `5` | `5` | `0` | Exact 48-byte content persisted each iteration |

## 14. Build and Bundle Metrics

- `npm run typecheck`: `EXIT=0` (`19,437 ms`)
- `npx tsc --noEmit -p tsconfig.node.json`: `EXIT=0` (`3,020 ms`)
- `npm run lint`: `EXIT=0` (`15,348 ms`, `0` errors, `0` warnings)
- `npm run verify:deploy`: `EXIT=0` (`527 ms`)
- `npm run build` (no manual `NODE_OPTIONS`): `EXIT=0` (`199,105 ms`; manifest `197,703 ms`)
- `npm run verify:bundle`: `EXIT=0` (`561 ms`) — Initial JS `571.0 kB` / `172.7 kB` gzip; Initial CSS `187.3 kB` / `35.9 kB` gzip
- `npm run audit:build-output`: `EXIT=0` (`15/15 PASS`, `551 ms`)
- `git diff --check`: `EXIT=0` (`131 ms`)
- `editor.main-BQeq-g5W.js`: `4,181,293 B` (`1,075,603 B` gzip)
- `offline-editor-manifest.json`: `buildId: "ed-ef573ad9"`, `74` required, `1` optional, `0` missing
- `dist/app/sw.js`: `editor.main` excluded (`false`), Monaco CSS excluded (`false`), `16` precache entries (`779.91 KiB`)
- `fullstackFeature` static closure: `37` files; `SnapshotManagerModal`, `FileTimelinePanel`, `SnippetManagerModal`, `editor.main` all `false`

## 15. Security Audit Results

- `npm audit --omit=dev --json`: `EXIT=1` — `0` info, `0` low, `1` moderate (`monaco-editor`), `1` high (`dompurify`), `0` critical, `2` total
- `npm audit --json`: `EXIT=1` — `2` total (same two root advisories)
- `npm --prefix apps/marketing audit --json`: `EXIT=0` — `0` vulnerabilities

## 16. Updated Bug Register

Appended `QA-FOLLOWUP-04C Remediation Update (2026-12-26)` to `docs/qa/BUG-REGISTER.md`:
- Original reported QA bugs: **`14/14`** (`GB-QA-001`..`GB-QA-014`) — unchanged (`0` open).
- Post-audit fixed & verified: **`4`** (`GB-QA-017`, `GB-QA-018`, Task C, Task E-04B).
- Mitigated in application (upstream bug remains): **`1`** (`GB-QA-016`).
- Open / blocked by upstream (vulnerable configuration not observed): **`1`** (`GB-QA-015`).

## 17. Owner Decision Matrix

### `GB-QA-015` — Vendored `dompurify@3.4.17` (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`)

| Option | Security Impact | Functional Impact | Maintenance Cost | Owner Approval | Recommended |
| --- | --- | --- | --- | :---: | :---: |
| **A. Wait for official upstream Monaco fix** | Low practical risk while `SAFE_FOR_TEMPLATES` stays `false` and `<form>` stays excluded; audit stays red (`2` vulns) | Zero regression; keeps `occurrencesHighlight: 'singleFile'` | Low (re-check next stable Monaco release) | Yes (to defer) | **Yes** |
| B. Supported app mitigation | Already inactive (`SAFE_FOR_TEMPLATES` unreachable) | None | None | No | Complementary (already in place) |
| C. Reviewed dependency backport / Monaco fork | Could patch vendored `dompurify.js` to `3.5.2` | Risk of subtle Monaco markdown/Trusted Types divergence | High (fork/patch-package per upgrade) | Yes | No |
| D. Accept residual risk explicitly | Audit stays red until upstream patch | Zero regression | Low | Yes (explicit) | Only if owner approves deferral |

### `GB-QA-016` — Upstream Monaco `0.56.0`–`0.58.0` HTML `LineTokens` Race

| Option | Security Impact | Functional Impact | Maintenance Cost | Owner Approval | Recommended |
| --- | --- | --- | --- | :---: | :---: |
| A. Wait for official upstream Monaco fix | None | Restores HTML `autoSurround` once upstream fixes `_refilterCompletionItems` / `LineTokens` | Low | No | Complementary |
| **B. Keep scoped HTML-only `autoSurround: 'never'`** | None | Eliminates `LineTokens` errors (`5/5 PASS`) and trailing `>` wrap corruption; keeps completion, brackets, occurrence highlighting, and non-HTML `autoSurround` intact | Very low (2-line option) | Yes (minor UX tradeoff: `<` replaces HTML selection instead of wrapping it) | **Yes** |
| C. Backport patch | None | Same as A | High | Yes | No |
| D. Revert mitigation & accept `0/5` failures | None | Reintroduces `LineTokens` errors and `<!-- ... -->>` corruption | Low | Yes | No |

## 18. Remaining Limitations

- `GB-QA-015` (HIGH, upstream): Vendored `dompurify@3.4.17` advisories pending upstream Monaco release.
- `GB-QA-016` (MEDIUM, upstream): Underlying Monaco `0.56.0`–`0.58.0` bug remains (mitigated for HTML via `autoSurround: 'never'`).
- Cold-offline-to-online reconnect requires reload to re-enable `tsMode` semantic providers (documented in `edit.limitations`).
- `typescript-compiler` remains separate from `optional-ts-worker`.
- Linux CI build execution not available in this Windows environment.
- Unchanged out-of-scope items remain tracked: live WebContainer (`e2e-phase14`), native WASM (`e2e-phase19`), live BYOK/Supabase/Redis/GitHub integrations, desktop `Ctrl+Plus` reflow zoom, Issue `#63` engine-level read-only SQL enforcement, optional `SessionManager.tsx` retirement, and Phase 11B `#91` / `#69`.

## 19. Files Created and Modified

Created:
- `docs/qa/QA-FOLLOWUP-04C-REPORT.md`
- `docs/qa/QA-FOLLOWUP-04C-RESULTS.json`

Modified:
- `src/components/workbench/WorkbenchEditorArea.tsx` (HTML-only `autoSurround: 'never'`)
- `src/components/CodeEditor.tsx` (HTML-only `autoSurround: 'never'`)
- `src/services/offline/offlineReadinessService.ts` (reload-after-reconnect limitation note)
- `docs/qa/BUG-REGISTER.md` (append-only `QA-FOLLOWUP-04C` update)

Note: Workspace auto-commits moved `HEAD` to `afc24ab8` during execution (no manual commits/pushes performed). Rerunning existing QA scripts also updated their tracked screenshot files in `docs/qa/evidence/`.

## 20. Final Recommendation

**`READY FOR FINAL COMPREHENSIVE QA AUDIT — WITH DOCUMENTED UPSTREAM BLOCKERS`**

All actionable application defects and intermittent failures are resolved and repeatedly verified (`e2e-phase02-offline` `5/5`, `e2e-phase03-checkpoints` `5/5`, `qa-fix-05-verify` `3/3`, `qa-followup-04` `5/5` + offline `0` err, immediate `Ctrl+S` `5/5`, `13` targeted regressions all `EXIT=0`, `0` TS errors, `0` ESLint errors/warnings, build passes without manual `NODE_OPTIONS`). Both remaining upstream items (`GB-QA-015`, `GB-QA-016`) are thoroughly reproduced, scoped, documented, and surfaced with an owner decision matrix. This recommendation authorizes proceeding to the Final Comprehensive QA Audit as a verification activity only — it does NOT constitute security approval, release approval, owner risk acceptance, or authorization to start Phase 11B.

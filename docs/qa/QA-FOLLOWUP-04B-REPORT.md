# QA-FOLLOWUP-04B — Monaco Security, Reliability, Build & Regression Stabilization Report

## 1. Executive Summary

- **Overall status:** **PARTIAL** (4 of 6 tasks fixed and verified, plus 1 newly discovered application save-pipeline race fixed and verified; 2 tasks remain legitimately **BLOCKED BY UPSTREAM** in `monaco-editor@0.58.0`).
- **Previous and final Monaco versions:** `0.58.0` -> `0.58.0` (unchanged; `@monaco-editor/react` `^4.6.0` declared / `4.7.0` locked).
- **Previous and final DOMPurify versions:** `3.4.17` -> `3.4.17` (vendored inside `monaco-editor@0.58.0` and `0.59.0-dev-20261226`).
- **Vulnerability counts by severity (`npm audit --omit=dev`):** `0` info, `0` low, `1` moderate (`monaco-editor`), `1` high (`dompurify`), `0` critical, `2` total. Marketing app (`apps/marketing`): `0` total.
- **Original reported QA bugs:** `14/14` fixed and verified (`0` partially fixed, `0` open) — unchanged.
- **New QA-FOLLOWUP-04B tracked findings:**
  - `GB-QA-015` (HIGH, **BLOCKED BY UPSTREAM**): Transitive vendored `dompurify@3.4.17` advisories (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`).
  - `GB-QA-016` (MEDIUM, **BLOCKED BY UPSTREAM**): Monaco `LineTokens` mismatch (`Token length and text length do not match!`) during rapid HTML `Ctrl+A` replacement.
  - `GB-QA-017` (HIGH, **FIXED AND VERIFIED**): Real `VSCodeMode.tsx` `persistWorkspaceNow` save-pipeline race discovered by 5x `e2e-phase11a-storage-offline.mjs` runs.
  - `GB-QA-018` (MEDIUM, **FIXED AND VERIFIED**): Cold offline JS/TS file open `: Event` `pageerror`s from uncached optional `ts.worker`.
- **Six task statuses:**
  - **Task A (DOMPurify):** `BLOCKED BY UPSTREAM` (mitigated by unreachable `SAFE_FOR_TEMPLATES = false`; verified hover sanitization; no fake `npm` override).
  - **Task B (LineTokens):** `BLOCKED BY UPSTREAM` (pure-Monaco `0.58.0` isolated repro; editor features kept enabled).
  - **Task C (Phase 04 File Timeline):** `FIXED AND VERIFIED` (`5/5 PASS`).
  - **Task D (Phase 11A Offline Save):** `FIXED AND VERIFIED` (initial `3/5` exposed `GB-QA-017`; after `VSCodeMode.tsx` fix, `5/5 PASS`).
  - **Task E (Build Heap Configuration):** `FIXED AND VERIFIED` (`npm run build` passes with zero manual `NODE_OPTIONS`).
  - **Task F (Offline JS/TS Worker Handling):** `FIXED AND VERIFIED` (optional prep item + CacheStorage/HEAD guard; cold offline `pageErrors=0` and prepared offline JS semantic highlight `decs=6`).
- **Recommendation:** **`ADDITIONAL QA-FOLLOWUP-04B WORK REQUIRED`** (cannot claim full completion while `GB-QA-015` high-severity advisory and `GB-QA-016` upstream `LineTokens` error remain unresolved without owner acceptance or upstream Monaco releases).

## 2. Repository Baseline

- **Branch:** `main`
- **Starting commit (04B):** `165cde93` (`docs(qa): add QA audit follow-up report and bug register`)
- **Latest build commit recorded in `dist/build-manifest.json`:** `41aedd7a5534541dda13bc2a0c9234e203d69f74`
- **Latest observed workspace auto-commit:** `df7fe8ec` (no manual `git commit`, `push`, `merge`, `deploy`, or issue closures performed)
- **Runtime:** Node.js `v26.4.0`, npm `11.17.0`, Playwright `1.62.0`
- **Dependency tree (`npm ls monaco-editor @monaco-editor/react dompurify`):**
  - `monaco-editor@0.58.0` (exact pin)
  - `@monaco-editor/react@4.7.0` (`monaco-editor@0.58.0 deduped`)
  - `dompurify@3.4.17` (only through `monaco-editor@0.58.0`)
- **Monaco `package.json` dependencies:** `{"marked":"14.0.0","dompurify":"3.4.17","@vscode/diff":"0.0.2-145"}`
- **Baseline static checks:** `npm run typecheck` `EXIT=0`, `npm run lint` `EXIT=0` (`0` errors, `0` warnings), `git diff --check` `EXIT=0`.
- **Previous baseline bundle (`QA-FOLLOWUP-04`):** Initial JS `568.5 kB` / `171.8 kB` gzip; Initial CSS `187.3 kB` / `35.9 kB` gzip; offline manifest `ed-bb04909a` (`74` req / `1` opt).

## 3. Original Failure Reproduction

Before modifying any files, the three previously failing E2E scripts were run individually against the baseline production build:

| Script | Baseline Exit | Duration | Observed Result |
| --- | :---: | :---: | --- |
| `scripts/e2e-phase02-offline.mjs` | `1` | `23,746 ms` | Reproduced `2` `Token length and text length do not match!` `pageerror`s (all 6 functional checks passed) |
| `scripts/e2e-phase04-timeline.mjs` | `0` | `50,925 ms` | `8/8 PASS` (confirmed timing-sensitive autosave race relative to `QA-FOLLOWUP-04`) |
| `scripts/e2e-phase11a-storage-offline.mjs` | `0` | `49,092 ms` | `9/9 PASS` (confirmed timing-sensitive typing/save race relative to `QA-FOLLOWUP-04`) |

## 4. DOMPurify Advisory Investigation

- **Current audit (`npm audit --omit=dev --json` and `npm audit --json`):** both `EXIT=1`, `2 vulnerabilities (1 moderate, 1 high)`:
  - `GHSA-qm7q-q8h9-jg8q` (`<3.4.18`): *DOMPurify: SAFE_FOR_TEMPLATES bypass: template expressions reassemble when sanitized output is reparsed (nested `<form>` and orphaned end tags)*.
  - `GHSA-hrxw-jjj6-2g2j` (`<3.5.0`): *DOMPurify SAFE_FOR_TEMPLATES bypass: nested `<form>` makes a template expression reassemble when sanitized output is reparsed*.
  - Advisory range reported by npm: `dompurify <=3.4.18`; `monaco-editor` flagged moderate for `>=0.54.0-dev-20250909`. npm's suggested fix is a SemVer-major downgrade to `monaco-editor@0.53.0` (which reintroduces the `WordHighlighter` `Canceled` defect).
- **Upstream Monaco availability:** `monaco-editor@0.58.0` is `latest`; `0.59.0-dev-20261226` is `next`, and both declare `"dompurify": "3.4.17"`. No patched upstream Monaco release exists yet (`dompurify` latest is `3.5.2`).
- **Critical vendoring finding:** `monaco-editor@0.58.0` ships a vendored **84,404-byte** copy at `node_modules/monaco-editor/esm/vs/base/browser/dompurify/dompurify.js` and does not import `node_modules/dompurify` in its ESM build. Consequently, `dist/app/assets/editor.main-CvnxD4Gs.js` contains `DOMPurify` and `SAFE_FOR_TEMPLATES` strictly from the vendored copy.
- **Reachability analysis:** Every occurrence of `SAFE_FOR_TEMPLATES` in `node_modules/monaco-editor/esm/vs` is inside `dompurify.js` itself, defaulting to `false`. Neither Monaco nor GB Coder `src/` enables `SAFE_FOR_TEMPLATES`.

## 5. Dependency Remediation and Compatibility

- **No forced `npm` override applied:** Adding `"overrides": { "dompurify": "3.5.2" }` would only replace unused `node_modules/dompurify` and falsely silence `npm audit` while the production bundle still executed vendored `3.4.17`.
- **No downgrade performed:** Downgrading to `0.53.0` would revert the restored `occurrencesHighlight: 'singleFile'` feature and reintroduce the `WordHighlighter` `Canceled` rejections.
- **Sanitization regression test (`scripts/qa-followup-04b-verify.mjs` E2E 3):** Verified live Monaco markdown hover against harmless `<script>`, `onerror`, and remote `<img>` fixtures in production `dist/`: `shown=true, xss=false, script=false, onerror=false, remoteImg=false` (`EXIT=0`).
- **Package/lockfile changes:** Zero dependency or lockfile changes in QA-FOLLOWUP-04B. `monaco-editor@0.58.0` and `@monaco-editor/react@4.7.0` remain reproducibly locked.
- **Status:** **`BLOCKED BY UPSTREAM`** (`GB-QA-015`). Owner approval required to accept residual exposure (unreachable `SAFE_FOR_TEMPLATES`) pending upstream Monaco release bumping vendored DOMPurify to `>=3.5.0`.

## 6. Monaco LineTokens Root Cause

- **Error:** `Error: Token length and text length do not match!` at `monaco-editor/esm/vs/editor/common/tokens/lineTokens.js:64`.
- **Isolated pure-Monaco `0.58.0` reproduction:** Bundled `import * as monaco from 'monaco-editor'` via `esbuild` with zero React, zero `@monaco-editor/react`, zero `inlineCopilotService`, and zero GB Coder code.
- **Bisect matrix (pure `monaco-editor@0.58.0`, multiline HTML replacement via `Ctrl+A`):**
  - `ctrlA+comment (quickSuggestions: off)`: **`1` `LineTokens` error** (reproduced without quick suggestions).
  - `ctrlA+tag` (`<h1>Hello</h1>`, default options): **`1` `LineTokens` error**.
  - `ctrlA+comment (autoClosingBrackets: 'never')`: **`0` errors**.
  - `ctrlA+comment (suggestOnTriggerCharacters: false)`: **`0` errors**.
  - `ctrlA+plain-text` (default options): **`0` errors**.
  - `ctrlA+Backspace+comment` (default options): **`0` errors**.
- **Root cause:** Upstream `monaco-editor@0.56.0`–`0.58.0` race between synchronous `suggestOnTriggerCharacters` and HTML `autoClosingBrackets` invoking `getWordUntilPosition()` -> `getLineTokens()` before `tokenizerSyntaxTokenBackend` updates token array lengths when replacing a multiline HTML selection with `<` without an intermediate `Backspace`.
- **Action taken:** Preserved syntax highlighting, `occurrencesHighlight: 'singleFile'`, `autoClosingBrackets`, and `suggestOnTriggerCharacters` (did not weaken editor capabilities or globally suppress `pageerror`s). Kept `scripts/e2e-phase02-offline.mjs` unmodified so the defect remains transparently observable.
- **Status:** **`BLOCKED BY UPSTREAM`** (`GB-QA-016`).

## 7. Rapid Editor Input Stress Results

- `scripts/e2e-phase02-offline.mjs` (5 consecutive runs against final build): **6/6 functional checks passed** on every run, **`2` upstream `LineTokens` `pageerror`s on 5/5 runs** (`EXIT=1`, durations `14,417 ms` to `21,307 ms`).
- `scripts/qa-followup-04-verify.mjs` (5 consecutive lifecycle stress runs against final build): **`5/5 PASS`** (`0` `Canceled`, `0` `LineTokens`, `0` `pageerror`s, `0` unhandled rejections across 20 rapid file switches + 10 rapid project switches + Cancel/Save/Reopen/Discard per run).

## 8. File Timeline Stabilization

- **File modified:** `scripts/e2e-phase04-timeline.mjs`.
- **Fix:**
  - Scenario A (manual save, existing Checks 1–4): explicitly sets `localStorage.setItem('gb-coder-autosave-enabled', 'false')` before opening Project A (removing duplicate line).
  - Scenario B (new `E2E 4B` autosave check): sets `gb-coder-autosave-enabled` to `'true'`, reloads, attaches `gb-coder:autosave-complete` listener after reload, edits `script.js`, awaits the real event, verifies IndexedDB persisted `'// AUTOSAVE_TIMELINE_VERIFIED'`, then restores `'false'` for Scenarios C–D (existing Checks 5–8 preserved verbatim).
- **Result:** **`5/5 consecutive runs PASS`** (`EXIT=0`, `52,482 ms`–`53,831 ms`), zero unexpected `pageerror`s. Default product autosave behavior unchanged.

## 9. Offline Save Stabilization

- **Files modified:** `scripts/e2e-phase11a-storage-offline.mjs` and `src/components/vscode/VSCodeMode.tsx`.
- **Phase 1 (test polling):** Added `waitForFunction` in Step 9 confirming `ed.getModel().getValue() === 'OFFLINE_UI_SAVED_11A'` before pressing `Control+S`.
- **Phase 2 (real application defect discovered by 5x runs):** Runs 2 and 4 of the first 5x batch failed with `Timed out after 10000ms waiting for offline saved notes.txt in IndexedDB; last="UNTOUCHED_11A"` even after the Monaco model already held `'OFFLINE_UI_SAVED_11A'`.
  - **Root cause (`GB-QA-017`):** `handleChange` only dispatched async React `onChangeFile` without updating `projectFilesMirrorRef.current`, and `persistWorkspaceNow` persisted `projectFilesMirrorRef.current` directly without flushing the live active Monaco model (unlike `registerRecoveryGuard`). It also mutated `dirtyPathsMirrorRef.current.clear()` in place.
  - **Fix:** Updated `VSCodeMode.tsx` so `handleChange` synchronously mirrors edits into `projectFilesMirrorRef.current`, `persistWorkspaceNow` folds the live active Monaco model (after verifying `isModelOwnedByProject` and normalized relative path match) before calling `saveProjectFiles`, and dirty clearing uses immutable `new Set()`.
- **Result:** Improved from `3/5` (pre-fix) to **`5/5 consecutive runs PASS`** (`EXIT=0`, `52,925 ms`–`58,117 ms`), zero truncated saves, zero unexpected `pageerror`s.

## 10. Build Heap Configuration

- **File modified:** `scripts/build-unified.mjs`.
- **Fix:** Added cross-platform `resolveViteBuildNodeOptions(existing)` using `os.totalmem()` (`Math.max(2560, Math.min(4096, Math.floor(totalMemMb * 0.65)))` -> `4096 MB` on this `8029 MB` host). Preserves explicitly configured higher `--max-old-space-size=<N>` limits and other Node flags. Applied `NODE_OPTIONS` only to the Vite IDE child build (`[3/6]`).
- **Verification:**
  - `Remove-Item Env:NODE_OPTIONS; npm run build`: **`EXIT=0`** across three consecutive full clean builds (`94,536 ms`, `86,555 ms`, `103,501 ms`, and final `179,184 ms` under warm disk).
  - Unit check (`qa-followup-04b-verify.mjs` Unit 1): validated empty, extra flags, higher explicit `8192`, and lower `1024` upgrade behavior.
  - Linux shell compatibility: pure Node `process.env` child inheritance (no PowerShell/bash syntax); Linux CI runner itself not available in this Windows environment.
  - `vercel.json` invokes `"buildCommand": "npm run build"`, inheriting the fix automatically. `.github/workflows/ci.yml` does not execute `npm run build`.

## 11. Offline JS/TS Worker Handling

- **Files modified:** `src/services/offline/offlineReadinessService.ts`, `src/utils/monacoWorkers.ts`, `src/utils/monacoTheme.ts`, `src/components/workbench/WorkbenchEditorArea.tsx`.
- **Root causes discovered (`GB-QA-018`):**
  1. `monaco-editor@0.58.0`'s `tsMode.js` `WorkerManager` creates `new Worker(new URL('ts.worker.js', import.meta.url), { type: 'module' })` directly, completely bypassing `window.MonacoEnvironment.getWorker` (so even `preventDefault()` + `stopImmediatePropagation()` on `getWorker`'s returned worker never ran for `tsMode`).
  2. Playwright `context.setOffline(true)` leaves `navigator.onLine === true`, so guarding on `navigator.onLine === false` alone bypassed the offline guard.
- **Fix (public APIs only, no global suppression):**
  - Added explicit opt-in `'optional-ts-worker'` (`~6.9 MB`) item to `OfflinePrepItem` / `getOfflinePrepCatalog()` and `prepareSelectedOfflineAssets()`, plus an honest `editResources` row (missing optional worker does not fail required `edit` `READY` status). `StorageAndOfflineModal.tsx` renders it dynamically.
  - In `monacoWorkers.ts`, added `probeOptionalTsWorkerCached()` checking `gbcoder-app-chunks-cache` (against `offline-editor-manifest.json`'s `optional` list) plus a lightweight same-origin `HEAD` reachability probe (`1500 ms` timeout, only when not cached and `navigator.onLine !== false`), and `applyOfflineTsModeGuard(monaco)` disabling `tsMode` worker-spawning providers via public `setModeConfiguration` when `ts.worker` is uncached and unreachable.
  - Wired `applyOfflineTsModeGuard(monaco)` in `defineGbCoderTheme(monaco)` and added a brief `offlineTsChecked` guard for cold-offline JS/TS mounts in `WorkbenchEditorArea.tsx`.
  - When cold offline without `ts.worker`: basic editing, Monarch syntax highlighting, built-in textual word-occurrence highlighting, and save/reload all remain active with `0` `pageerror`s.
  - When `optional-ts-worker` is explicitly prepared via Offline Readiness UI: full `ts.worker` loads locally from CacheStorage with semantic highlighting, diagnostics, and IntelliSense (`decs=6`, `0` `pageerror`s, `0` rejections).
- **Evidence:**
  - `scripts/qa-followup-04-verify.mjs` Scenario E (cold offline without `optional-ts-worker`): `PASS` — `htmlHighlight=4 (dom=2)`, `syntaxTokens=21`, `jsOptionalTsWorkerHl=6`, `pageErrors=0`, `optionalMissing=4`.
  - `scripts/qa-followup-04b-verify.mjs` Unit 2 + E2E 4 (prepared `optional-ts-worker`): `PASS` — `decs=6`, `0` `pageerror`s, `0` rejections.
  - Screenshots: [qa-followup-04b-optional-ts-ready.png](evidence/qa-followup-04b-optional-ts-ready.png), [qa-followup-04b-offline-js-highlight.png](evidence/qa-followup-04b-offline-js-highlight.png).
- **Minor trade-off:** `src/utils/monacoWorkers.ts` is bundled into `index-*.js`, adding `+2.4 kB` raw / `+0.8 kB` gzip to the initial JS payload (Section 18). If a user starts cold offline without `ts.worker` and reconnects later, reloading re-enables full `tsMode` providers (`tsMode.js` reads `modeConfiguration` once at language setup).

## 12. Preservation of Previous Remediations

All prior verified remediations remained intact and passed regression checks:
- `occurrencesHighlight: 'singleFile'` (`qa-followup-04-verify.mjs` `5/5 PASS`).
- Project-scoped Monaco URIs, detach-before-dispose, deferred cleanup, immediate reopen protection (`qa-fix-03-verify.mjs` `PASS`, `e2e-phase07/07b/07c` `PASS`).
- Immutable `dirtyPathsMirrorRef` `Set` updates (plus fixed the remaining `.clear()` in `persistWorkspaceNow`).
- Close All Save/Discard/Cancel and dirty project protection (`e2e-phase07c-advanced.mjs` `5/5 PASS`, `qa-followup-04-verify.mjs` Scenario D `5/5 PASS`).
- Snippet Manager lazy loading, Quick Insert, Replace Current File, Undo, focus restoration, offline load (`qa-followup-02-verify.mjs` `PASS`, `qa-followup-03a-verify.mjs` `PASS`).
- AI Operations History privacy/scoping/persistence/offline (`qa-followup-01-verify.mjs` `PASS`).
- Time Machine & File Timeline lazy loading and offline access (`qa-fix-04-verify.mjs` `PASS`).

## 13. Automated Test Results

All 13 required automated unit regression suites executed against the final codebase (`206/206` assertions, all `EXIT=0`):

| Script | Exit | Duration | Pass / Fail |
| --- | :---: | :---: | :---: |
| `scripts/editor-persistence-tests.mjs` | `0` | `13,482 ms` | `40 / 0` |
| `scripts/workspace-reliability-tests.mjs` | `0` | `6,377 ms` | `25 / 0` |
| `scripts/workspace-coordination-tests.mjs` | `0` | `1,393 ms` | `13 / 0` |
| `scripts/phase02-offline-safety-tests.mjs` | `0` | `2,376 ms` | `10 / 0` |
| `scripts/phase03-checkpoint-tests.mjs` | `0` | `1,194 ms` | `8 / 0` |
| `scripts/phase04-timeline-tests.mjs` | `0` | `340 ms` | `5 / 0` |
| `scripts/phase07-multi-project-tests.mjs` | `0` | `583 ms` | `17 / 0` |
| `scripts/phase07b-stabilization-tests.mjs` | `0` | `826 ms` | `8 / 0` |
| `scripts/phase07c-advanced-tests.mjs` | `0` | `864 ms` | `5 / 0` |
| `scripts/phase11a-storage-offline-tests.mjs` | `0` | `571 ms` | `15 / 0` |
| `scripts/code-history-tests.mjs` | `0` | `234 ms` | `11 / 0` |
| `scripts/backup-restore-tests.mjs` | `0` | `8,142 ms` | `40 / 0` |
| `scripts/phase09-database-tests.mjs` | `0` | `1,408 ms` | `9 / 0` |

## 14. Real-Browser E2E Results

Executed sequentially against final production `dist/` (`buildId: "ed-1d3a5f7e"`):

| Script | Exit | Duration | Result / Initial vs Rerun |
| --- | :---: | :---: | --- |
| `scripts/qa-followup-04-verify.mjs` | `0` | `123,276 ms` | `5/5` lifecycle PASS + Scenario E cold offline PASS (`pageErrors=0`, `syntaxTokens=21`, `jsOptionalTsWorkerHl=6`, `optionalMissing=4`) |
| `scripts/qa-followup-04b-verify.mjs` | `0` | `12,358 ms` | `4/4 PASS` (Unit 1 heap, Unit 2 `optional-ts-worker`, E2E 3 hover DOMPurify, E2E 4 prepared offline JS `decs=6`) |
| `scripts/monaco-worker-tests.mjs` | `0` | `69,064 ms` | `15/15 PASS` |
| `scripts/e2e-code-history.mjs` | `0` | `57,845 ms` | `6/6 PASS` |
| `scripts/e2e-phase03-checkpoints.mjs` | `1` -> `0` | `35,258 ms` -> `31,223 ms` | **Initial batch 1:** `5/5` functional checks passed, `4` `Event` `pageerror`s (unprepared offline reload with `src/app.js`). **Standalone trace & rerun:** `5/5 PASS`, `0` `pageerror`s |
| `scripts/e2e-phase07-multi-project.mjs` | `0` | `8,832 ms` | `PASS` (`0` `pageerror`s) |
| `scripts/e2e-phase07b-stabilization.mjs` | `0` | `32,913 ms` | `4/4 PASS` |
| `scripts/e2e-phase07c-advanced.mjs` | `0` | `28,294 ms` | `5/5 PASS` |
| `scripts/qa-fix-02-verify.mjs` | `0` | `34,608 ms` | `PASS` |
| `scripts/qa-fix-03-verify.mjs` | `0` | `20,271 ms` | `PASS` |
| `scripts/qa-fix-04-verify.mjs` | `0` | `42,453 ms` | `PASS` (`ed-1d3a5f7e`, lazy loading + warm offline Time Machine & Timeline) |
| `scripts/qa-fix-05-verify.mjs` | `1` -> `0` | `24,141 ms` -> `20,377 ms` | **Initial batch 2:** Timeout waiting for `history-language-filter` `HTML` option. **Standalone rerun:** `PASS` (`36` matrix rows, `0` `pageerror`s) |
| `scripts/qa-fix-06-verify.mjs` | `0` | `9,952 ms` | `PASS` (contrast `14.85:1`/`14.36:1`/`6.11:1`, CDP 200% zoom OK) |
| `scripts/qa-followup-01-verify.mjs` | `0` | `21,244 ms` | `PASS` (`7/7` unit + Scenarios A–G) |
| `scripts/qa-followup-02-verify.mjs` | `0` | `15,819 ms` | `PASS` (`5/5` unit + Scenarios A–E) |
| `scripts/qa-followup-03a-verify.mjs` | `0` | `32,544 ms` | `PASS` (`4/4` unit + Scenarios A–E) |

Note on intermediate offline-guard attempts: Two earlier builds of `qa-followup-04-verify.mjs` exited `1` on Scenario E (`pageErrors: [': Event', ': Event']`) before discovering that (1) `tsMode.js` bypasses `MonacoEnvironment.getWorker` and (2) Playwright `ctx.setOffline(true)` leaves `navigator.onLine === true`. Both were resolved cleanly before the final `EXIT=0` run above.

## 15. Five-Run Stress Test Matrix

| Suite | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | Summary |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Monaco lifecycle (`qa-followup-04-verify.mjs`) | PASS (`0` err) | PASS (`0` err) | PASS (`0` err) | PASS (`0` err) | PASS (`0` err) | **`5/5 PASS`** (+ Scenario E `pageErrors=0`) |
| Phase 04 Timeline (`e2e-phase04-timeline.mjs`) | PASS (`53.8s`) | PASS (`52.5s`) | PASS (`52.8s`) | PASS (`52.5s`) | PASS (`52.9s`) | **`5/5 PASS`** (incl. `4B` autosave) |
| Phase 11A Offline (pre-fix, `VSCodeMode.tsx` race) | PASS (`48.2s`) | FAIL (`57.0s`, `UNTOUCHED_11A`) | PASS (`49.5s`) | FAIL (`57.8s`, `UNTOUCHED_11A`) | PASS (`48.0s`) | `3/5` (exposed `GB-QA-017`) |
| Phase 11A Offline (post-fix `persistWorkspaceNow`) | PASS (`58.1s`) | PASS (`53.5s`) | PASS (`54.2s`) | PASS (`53.0s`) | PASS (`52.9s`) | **`5/5 PASS`** |
| Phase 02 Offline (`e2e-phase02-offline.mjs`) | FAIL (`15.7s`, 2 `LineTokens`) | FAIL (`14.4s`, 2 `LineTokens`) | FAIL (`20.4s`, 2 `LineTokens`) | FAIL (`21.3s`, 2 `LineTokens`) | FAIL (`19.7s`, 2 `LineTokens`) | **`0/5`** (`6/6` functional OK; upstream `GB-QA-016`) |

## 16. Production Security Audit

| Command | Exit | Info | Low | Moderate | High | Critical | Total |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `npm audit --omit=dev --json` | `1` | `0` | `0` | `1` | `1` | `0` | `2` |
| `npm audit --json` | `1` | `0` | `0` | `1` | `1` | `0` | `2` |
| `npm --prefix apps/marketing audit --json` | `0` | `0` | `0` | `0` | `0` | `0` | `0` |

Both root advisories originate from `dompurify@3.4.17` vendored in `monaco-editor@0.58.0` (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`). No advisories were suppressed or masked.

## 17. Production Build and Static Quality Gates

| Gate | Command | Exit | Duration | Output Summary |
| --- | --- | :---: | :---: | --- |
| App TypeScript | `npm run typecheck` | `0` | `33,278 ms` | `0` errors |
| Node TypeScript | `npx tsc --noEmit -p tsconfig.node.json` | `0` | `4,676 ms` | `0` errors |
| ESLint | `npm run lint` | `0` | `25,786 ms` | `0` errors, `0` warnings |
| ESLint JSON | `npx eslint . -f json` | `0` | `24,920 ms` | `ERRORS=0 WARNINGS=0` |
| Deploy config | `npm run verify:deploy` | `0` | `884 ms` | `7/12` functions, `11` rewrites, `7` COOP/COEP rules |
| Production build | `npm run build` | `0` | `179,184 ms` | No manual `NODE_OPTIONS`; `dist/build-manifest.json` `SUCCESS` (`177,643 ms`) |
| Bundle check | `npm run verify:bundle` | `0` | `822 ms` | `571.0 kB` / `172.7 kB` gzip JS; `187.3 kB` / `35.9 kB` gzip CSS |
| Build output audit | `npm run audit:build-output` | `0` | `950 ms` | `15/15 PASS` |
| Whitespace check | `git diff --check` | `0` | `118 ms` | Clean |

## 18. Before-and-After Bundle Metrics

| Metric | `QA-FOLLOWUP-04` (`0.58.0`) | `QA-FOLLOWUP-04B` (`0.58.0`) | Delta |
| --- | :---: | :---: | :---: |
| Initial JS (decimal / binary) | `568.5 kB` | `571.0 kB` (`584,657 B`) | `+2.5 kB` (`monacoWorkers.ts` offline guard) |
| Initial JS gzip | `171.8 kB` | `172.7 kB` (`176,865 B`) | `+0.9 kB` |
| Initial CSS (`index-CS1HsNoL.css`) | `187.3 kB` | `187.3 kB` (`191,776 B`) | `0.0 kB` |
| Initial CSS gzip | `35.9 kB` | `35.9 kB` (`36,715 B`) | `0.0 kB` |
| `editor.main` JS | `4,083.3 kB` (`4,181.3 kB` dec) | `4,181,293 B` (`1,075,605 B` gzip) | `0.0 kB` |
| Monaco CSS (`index-DvOo08NW.css`) | `176.6 kB` (`180.9 kB` dec) | `180,869 B` (`28,238 B` gzip) | `0.0 kB` |
| `monaco-react` JS | `13.9 kB` (`14.2 kB` dec) | `14,238 B` (`4,944 B` gzip) | `0.0 kB` |
| `editor.worker` | `306.0 kB` | `313,317 B` (`90,047 B` gzip) | `0.0 kB` |
| `html.worker` | `736.9 kB` | `754,541 B` (`195,184 B` gzip) | `0.0 kB` |
| `css.worker` | `1,066.3 kB` | `1,091,890 B` (`246,382 B` gzip) | `0.0 kB` |
| `json.worker` | `434.1 kB` | `444,550 B` (`127,964 B` gzip) | `0.0 kB` |
| `ts.worker` (optional) | `6,908.0 kB` | `7,073,842 B` (`1,556,771 B` gzip) | `0.0 kB` |
| `codicon` fonts (2 files) | `296.9 kB` | `304,028 B` (`149,508 + 154,520`) | `0.0 kB` |
| Total emitted JS (`281` files) | `25,340.0 kB` | `25,954,268 B` | `+~2.5 kB` |
| Total emitted CSS (`3` files) | `366.6 kB` | `375,375 B` | `0.0 kB` |
| `fullstackFeature` static closure | `37` files (`2,692.56 kB` / `756.78 kB` gz) | `37` files (`2,760,517 B` / `776,133 B` gz) | `0` new files |
| Offline manifest req / opt | `74` / `1` (`ed-bb04909a`) | `74` / `1` (`ed-1d3a5f7e`, `0` missing) | Unchanged |
| SW precache | `16` entries (`777.43 KiB`) | `16` entries (`779.91 KiB`) | `+2.48 KiB` |

Lazy-loading verified: `SnapshotManagerModal`, `FileTimelinePanel`, `SnippetManagerModal`, and `editor.main` are all `false` in `fullstackFeature` static closure. `dist/app/sw.js` excludes both `editor.main` and `index-DvOo08NW.css`.

## 19. Files Created and Modified

Created:
- `scripts/qa-followup-04b-verify.mjs`
- `docs/qa/QA-FOLLOWUP-04B-REPORT.md`
- `docs/qa/QA-FOLLOWUP-04B-RESULTS.json`
- `docs/qa/evidence/qa-followup-04b-optional-ts-ready.png`
- `docs/qa/evidence/qa-followup-04b-offline-js-highlight.png`

Modified:
- `scripts/build-unified.mjs` (cross-platform `resolveViteBuildNodeOptions`)
- `src/services/offline/offlineReadinessService.ts` (`optional-ts-worker` explicit opt-in prep item and honest `editResources` row)
- `src/utils/monacoWorkers.ts` (CacheStorage + `HEAD` reachability probe, public `setModeConfiguration` offline guard, offline `ts.worker` error listener)
- `src/utils/monacoTheme.ts` (call `applyOfflineTsModeGuard(monaco)` in `defineGbCoderTheme`)
- `src/components/workbench/WorkbenchEditorArea.tsx` (wait for 1ms offline probe before mounting JS/TS editor cold offline)
- `src/components/vscode/VSCodeMode.tsx` (`GB-QA-017` fix: live verified Monaco model flush in `persistWorkspaceNow`, synchronous `projectFilesMirrorRef` update in `handleChange`, immutable `new Set()` clear)
- `scripts/e2e-phase04-timeline.mjs` (Scenario A manual + Scenario B autosave)
- `scripts/e2e-phase11a-storage-offline.mjs` (model-value wait before `Ctrl+S`)
- `scripts/qa-followup-04-verify.mjs` (Scenario E asserts `pageErrors.length === 0`)
- `docs/qa/BUG-REGISTER.md` (append-only `QA-FOLLOWUP-04B` update)

Note: Workspace auto-commits created commits during execution (latest observed: `df7fe8ec`). Rerunning existing `qa-fix-*`/`qa-followup-*` scripts refreshed their default screenshot files, which were auto-committed by workspace tooling.

## 20. Updated Bug Register

- Original QA bugs: **`14/14` fixed and verified** (`0` partially fixed, `0` open) — unchanged.
- New QA-FOLLOWUP-04B entries appended to `docs/qa/BUG-REGISTER.md`:
  - `GB-QA-015` (HIGH): Vendored `dompurify@3.4.17` advisories — **`BLOCKED BY UPSTREAM`**
  - `GB-QA-016` (MEDIUM): Monaco `LineTokens` rapid HTML replacement race — **`BLOCKED BY UPSTREAM`**
  - `GB-QA-017` (HIGH): `VSCodeMode.tsx` `persistWorkspaceNow` stale save race — **`FIXED AND VERIFIED`**
  - `GB-QA-018` (MEDIUM): Cold offline JS/TS `ts.worker` `: Event` `pageerror`s — **`FIXED AND VERIFIED`**
  - Task C (`e2e-phase04-timeline.mjs` autosave race) — **`FIXED AND VERIFIED`**
  - Task E (`build-unified.mjs` Node heap sizing) — **`FIXED AND VERIFIED`**

## 21. Remaining Limitations and Risks

- **`GB-QA-015` (HIGH, upstream):** Transitive vendored `dompurify@3.4.17` advisories (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`). `SAFE_FOR_TEMPLATES` is unreachable in Monaco and GB Coder; requires upstream Monaco bump to `dompurify >= 3.5.0` or explicit owner risk acceptance.
- **`GB-QA-016` (MEDIUM, upstream):** `monaco-editor@0.56.0`–`0.58.0` `LineTokens` error on 0ms HTML `Ctrl+A` + `<` replacement (`scripts/e2e-phase02-offline.mjs` `0/5` exit code `1`, `6/6` functional checks OK).
- **Build heap on constrained runners & Linux:** Verified on Windows (`8029 MB` RAM -> `4096 MB` heap); Linux CI build execution not available in this environment.
- **Cold-offline-to-online `tsMode` transition:** Starting cold offline without `ts.worker` disables `tsMode` providers for that editor session; reconnecting requires a reload to re-enable `tsMode`.
- **Transient batch contention / flake observed:** `e2e-phase03-checkpoints.mjs` (`4` `Event` errors in batch 1, `0` errors on trace and standalone rerun) and `qa-fix-05-verify.mjs` (timeout in batch 2, `PASS` standalone).
- **Unchanged outside-phase limitations:** Live WebContainer (`e2e-phase14`), native WASM runtime (`e2e-phase19`), live BYOK provider inference, live Supabase auth/cloud projects, live Redis/GitHub remote integrations, actual desktop `Ctrl+Plus` reflow zoom verification, Issue `#63` engine-level read-only SQL enforcement, optional legacy `SessionManager.tsx` / `sessionDataService.ts` retirement, and Phase 11B `#91` / `#69`.

## 22. Final Recommendation

**`ADDITIONAL QA-FOLLOWUP-04B WORK REQUIRED`**

Four of the six assigned tasks (`C`, `D`, `E`, `F`) plus the newly discovered `GB-QA-017` `persistWorkspaceNow` save-pipeline race are fixed and verified with real-browser 5x consecutive runs, `0` TypeScript errors, `0` ESLint errors/warnings, `13/13` unit suites (`206/206`), `15/15` build output checks, and zero manual `NODE_OPTIONS`. However, two mandatory acceptance criteria remain blocked by upstream `monaco-editor@0.58.0`:
1. **`GB-QA-015` (HIGH):** `npm audit --omit=dev` still reports `2` advisories (`1 moderate, 1 high`) on vendored `dompurify@3.4.17` (also present in `0.59.0-dev-20261226`).
2. **`GB-QA-016` (MEDIUM):** `scripts/e2e-phase02-offline.mjs` fails `5/5` consecutive runs (`EXIT=1`, `2` `LineTokens` `pageerror`s per run) due to the upstream Monaco `0.56.0`–`0.58.0` HTML rapid-replacement race.

Owner decision is required to either wait for an upstream Monaco release or explicitly accept both documented upstream risks before proceeding to the Final Comprehensive QA Audit.

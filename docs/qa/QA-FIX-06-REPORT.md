# QA-FIX-06: Test Reliability, Coverage & Verification Integrity Report

## 1. Executive Summary

- Overall status: **COMPLETE** (with documented unmounted-component and legacy warning follow-ups).
- Target bugs resolved:
  - **GB-QA-008 (P2)**: **FIXED AND VERIFIED**. `scripts/coep-resource-tests.mjs` now enforces server preflight, strict failure/zero-test nonzero exit handling, accurate `DISCOVERED/EXECUTED/PASSED/FAILED/SKIPPED/BLOCKED` reporting, accurate route parity (`/`, `/app/`, `/ide`, `/app/projects/coep-qa06/ide`, `/preview-popout`), real emitted `editor.worker-*.js` instantiation, and deterministic two-origin local COOP/COEP resource compatibility checks with zero flaky external CDN dependencies.
  - **GB-QA-014 (Test reliability, offline UI verification, mock IDB, light-theme contrast sub-scopes)**: **RESOLVED & VERIFIED**.
    - Phase 11A E2E passed **5/5 consecutive standalone runs** (`EXIT=0`, 0 `pageerror`s, 0 `time-machine-modal` timeouts) after replacing fragile 200ms sleeps and async `waitForFunction` calls with deterministic `openCommandAndRun` and Node IDB polling (`waitForSavedContent`).
    - Phase 02 and Phase 11A direct-IDB offline write shortcuts were replaced with real UI `Prepare Selected` -> offline -> Explorer/Monaco typing -> `Ctrl+S` -> offline reload verification.
    - Real production bug caught and fixed: **`Vary: Origin` Service Worker cache mismatch** (`vite.config.ts` `gbcoder-app-chunks-cache` lacked `ignoreVary: true`, causing offline ES module `import()` of chunks warmed by `fetch()` to fail with `net::ERR_FAILED`).
    - Real production bug caught and fixed: **`VscSelect` Escape conflict** (`AiProviderSettingsModal.tsx` capture-phase Escape listener closed the parent modal instead of only closing the open dropdown; `FileTimelineDiffModal.tsx` bubble listener guarded symmetrically).
    - Mock IndexedDB `store.getAll()` / `store.getAllKeys()` implemented in `scripts/audit-harness.mjs` and `scripts/test-project-creation-template-bundle.mjs` with zero missing-method warnings remaining.
    - Light-theme contrast fixed and measured in `WorkbenchBottomPanel.tsx` and `workbenchTheme.css` (`14.85:1` active tab, `6.11:1` Start WebContainer button).
    - Actual 200% browser zoom verified via Chromium CDP `Emulation.setPageScaleFactor` (`scale: 2`, `visualViewport: 640x400`, dock and editor visible).
- Remaining partial scope:
  - **GB-QA-006**: AI Operations History remains **PARTIALLY FIXED** (honest unavailable notice preserved).
  - **GB-QA-014** overall issue remains **OPEN** solely for legacy ESLint warning debt (`129` warnings: `0` errors) and unmounted legacy components (`SessionManager.tsx`, `SnippetManager.tsx`, 5 `VscSelect` controls).

## 2. Repository Baseline

- Branch: `main`
- Starting commit: `73267d02` (docs commit following `ce99a31f`)
- Latest observed commit: `3f988807` (workspace auto-commits recorded intermediate QA-FIX-06 edits during execution)
- Preserved existing work: All QA-FIX-01 through QA-FIX-05 fixes, `occurrencesHighlight: 'off'` (`monaco-editor@0.52.2`), duplicate `workbenchTheme.css` removal, historical QA reports, and historical QA-FIX-01..05 screenshots were preserved untouched.
- Working tree before doc updates: `M scripts/e2e-phase11a-storage-offline.mjs` (plus `git diff --check` exit `0`).

## 3. Before-Fix Reproduction Results

1. **GB-QA-008 (`scripts/coep-resource-tests.mjs`)**:
   - Command: `TEST_URL=http://127.0.0.1:49999 node scripts/coep-resource-tests.mjs`
   - Result before fix: printed `TOTAL: 0 | PASSED: 0 | FAILED: 0` followed by `ALL 15 COEP RESOURCE COMPATIBILITY TESTS PASSED SUCCESSFULLY!` and exited `0` (false-pass).
   - Also contained outdated root route checks, hardcoded/fallback logic, and unreliable third-party resource dependencies.
2. **Mock IndexedDB (`store.getAll` missing)**:
   - Command: `node scripts/phase1h-security-acceptance-tests.mjs`
   - Result before fix: emitted `[remoteTemplateCache] Persisting template archive to IndexedDB failed; using memory cache: TypeError: store.getAll is not a function`.
   - Incomplete mocks located in `scripts/audit-harness.mjs` and `scripts/test-project-creation-template-bundle.mjs`.
3. **Playwright `waitForFunction(async () => ...)` false-pass defect**:
   - Minimal repro in Chromium headless returned `RESOLVED_TRUE_BUG 78` (resolved immediately on an async callback returning `false` after 50ms).
   - Found in 5 scripts: `e2e-phase02-offline.mjs`, `e2e-phase11a-storage-offline.mjs`, `e2e-phase14-webcontainer-smoke.mjs`, `e2e-phase19-native-runtimes-smoke.mjs`, `qa-fix-04-verify.mjs`.
4. **Offline Monaco cold-load failure after replacing direct-IDB shortcut**:
   - `scripts/e2e-phase02-offline.mjs` failed offline waiting for `.monaco-editor .view-lines`.
   - Request trace proved `fetch('/app/assets/supabaseClient-DbNxBUmh.js')` (no `Origin` header) succeeded with `200`, while `import('/app/assets/supabaseClient-DbNxBUmh.js')` (sending `Origin: http://127.0.0.1:<port>`) failed with `net::ERR_FAILED` because `vite preview` emitted `Vary: Origin` and Workbox `matchOptions` lacked `ignoreVary: true`.
5. **AiProviderSettingsModal Escape conflict**:
   - `scripts/qa-fix-06-verify.mjs` failed at line 218 (`AssertionError: Escape closed parent AiProviderSettingsModal instead of dropdown`) because `AiProviderSettingsModal.tsx` attached a capture-phase `window.addEventListener('keydown', handleKeyDown, true)` listener that fired before React's synthetic `onKeyDown` on `VscSelect`.

## 4. GB-QA-008: COEP Test Remediation

- Rewrote `scripts/coep-resource-tests.mjs` with:
  - 5-second `preflightServer(BASE_URL)` verifying HTTP `200` and GB Coder IDE HTML before launching Chromium.
  - Strict exit logic (`summarizeAndExit()`): nonzero exit on fatal error, failed test, blocked test, `executed === 0`, or `executed < DISCOVERED_TESTS`.
  - Accurate counts: `DISCOVERED`, `EXECUTED`, `PASSED`, `FAILED`, `SKIPPED`, `BLOCKED`.
  - Route expectations aligned to `vercel.json` / `scripts/preview-combined.mjs`:
    - `/` intentionally non-isolated (`COEP: none`, `crossOriginIsolated === false`).
    - `/app/`, `/ide`, `/app/projects/coep-qa06/ide`, `/preview-popout` enforce `COOP: same-origin`, `COEP: require-corp`, `crossOriginIsolated === true`, `SharedArrayBuffer`.
  - Real emitted worker check from `dist/app/assets/editor.worker-*.js` (no hardcoded hash or Blob fallback).
  - Two local HTTP fixture servers (`compatFixture` with `CORP: cross-origin` + `ACAO: *`; `blockedFixture` without CORP/CORS) plus a dedicated isolated local COOP/COEP fixture host (`startIsolatedFixtureHost()`) for Tests 8, 9, and 10 so Chromium's actual COEP decision is tested instead of being masked by `vercel.json`'s `https:`-only `img-src`/`connect-src` CSP (without weakening `vercel.json` CSP).
- **Negative test (`TEST_URL=http://127.0.0.1:49999`)**:
  - `DISCOVERED: 12 | EXECUTED: 0 | PASSED: 0 | FAILED: 0 | SKIPPED: 0 | BLOCKED: 0`
  - `FATAL ERROR: Server preflight failed for http://127.0.0.1:49999: fetch failed`
  - Exit code: `1`.
- **Live local server test (`scripts/preview-combined.mjs --port=4175`)**:
  - `DISCOVERED: 12 | EXECUTED: 12 | PASSED: 12 | FAILED: 0 | SKIPPED: 0 | BLOCKED: 0`
  - Exit code: `0`.
  - Emitted worker verified: `/app/assets/editor.worker-BGelZEEP.js`.
  - Real COEP allow/block verified: `naturalWidth=1` (`compatFixture`), blocked (`blockedFixture`), `compatibleStatus=200`, `incompatibleBlocked=true`.
- **Final bug status**: `GB-QA-008` is **FIXED AND VERIFIED**.

## 5. Phase 11A E2E Reliability

- Historical flake: `time-machine-modal` timeout after Command Palette interaction.
- Root causes identified:
  1. Arbitrary 200ms sleeps before pressing `Enter` on Command Palette.
  2. `page.waitForFunction(async () => ...)` returning immediately on unresolved async predicates (caused false-passing wait before checkpoint restore finished writing `style.css`).
  3. Palette `fill('>...')` racing against focus / `30ms` `setSelectionRange(1, 1)` under concurrent CPU load.
  4. Ambiguous fuzzy locator `/Check Offline Readiness/i` instead of exact `role="option"` title.
- Changes in `scripts/e2e-phase11a-storage-offline.mjs`:
  - Added `openCommandAndRun(page, query, exactTitle)` waiting for modal visible, `Command search input` focused (`document.activeElement`), `inputValue()` matching `query`, and exact `role="option"` visible before click.
  - Added `waitForSavedContent(page, projectId, filePath, predicate, timeoutMs, label)` using deterministic Node polling over `readSavedFileContent`.
  - Replaced direct IDB `put('OFFLINE_SAVED_OK')` with real UI `Prepare Selected` -> offline -> Explorer open `notes.txt` -> real Monaco typing `OFFLINE_UI_SAVED_11A` -> `Ctrl+S` -> offline reload verification.
- **Intermediate concurrent run (before `openCommandAndRun` helper, while 6 Chromium suites ran concurrently)**:
  - Run 1/5: `EXIT=1` (line 406 `Offline: Check Offline Readiness` palette timeout, `54,418 ms`).
  - Run 2/5: `EXIT=1` (line 406 `Offline: Check Offline Readiness` palette timeout, `50,522 ms`).
  - Run 3/5: `EXIT=1` (line 372 `Project Time Machine: Open Checkpoints` palette timeout, `18,999 ms`).
  - Run 4/5: `EXIT=0` (9/9 PASS, `53,110 ms`).
  - Run 5/5: `EXIT=0` (9/9 PASS, `50,623 ms`).
- **Final 5 consecutive standalone runs (with `openCommandAndRun` + `waitForSavedContent`)**:
  - Run 1/5: **PASS 9/9**, `EXIT=0`, `63,064 ms`, `0` pageerrors.
  - Run 2/5: **PASS 9/9**, `EXIT=0`, `52,771 ms`, `0` pageerrors.
  - Run 3/5: **PASS 9/9**, `EXIT=0`, `54,683 ms`, `0` pageerrors.
  - Run 4/5: **PASS 9/9**, `EXIT=0`, `59,458 ms`, `0` pageerrors.
  - Run 5/5: **PASS 9/9**, `EXIT=0`, `69,963 ms`, `0` pageerrors.

## 6. Actual Offline UI Verification

- **Production fix**: Added `ignoreVary: true` to `gbcoder-app-chunks-cache` `matchOptions` in `vite.config.ts` (`SW_HAS_IGNORE_VARY: true` confirmed in built `dist/app/sw.js`). Immutable content-hashed same-origin bundles now match cleanly whether warmed by `fetch()` (no `Origin` header) or imported via ES module `import()` (sends `Origin`).
- **`scripts/e2e-phase02-offline.mjs`**:
  - Replaced direct-IDB offline write shortcut with explicit UI `Prepare Selected` (`prep-checkbox-lazy-editor-chunks`), going offline, navigating to `/app/`, opening the project, typing `<!-- PHASE02_OFFLINE_UI_EDIT_OK -->` inside Monaco, pressing `Ctrl+S`, polling IDB in Node, reloading completely offline, and verifying exact marker inside Monaco.
  - Result: **6/6 PASS**, `E2E_P02_EXIT=0` (`21s`).
- **`scripts/e2e-phase11a-storage-offline.mjs`**:
  - Same real UI flow for `notes.txt` (`OFFLINE_UI_SAVED_11A`) + offline reload verified across 5/5 consecutive runs.
- Remaining unsupported offline scenarios (honestly disclosed in UI): WebContainer boot, npm installs, GitHub sync, uncached remote templates, BYOK AI calls, and uncached WASM DB engines / ESM loaders on cold offline start.

## 7. Mock IndexedDB Improvements

- Updated `scripts/audit-harness.mjs` and `scripts/test-project-creation-template-bundle.mjs` to implement async `IDBRequest`-returning `store.getAll(query, count)` and `store.getAllKeys(query, count)` with key filtering, count limits, `structuredClone`, and accurate `transaction._pending` completion accounting.
- Direct contract test against `audit-harness.mjs` `globalThis.indexedDB`:
  - `{"emptyLen":0,"allALen":3,"oneA":[{"id":"k2","v":2}],"limALen":2,"keysA":["k1","k2","k3"],"keysLim":["k1","k2"],"allBLen":1,"cloneIsolated":true,"dbIsolated":true}` -> `MOCK_IDB_CONTRACT_OK` (`EXIT=0`).
- Regression results (zero `store.getAll` warnings):
  - `scripts/phase1h-security-acceptance-tests.mjs`: **21/21 PASS** (`EXIT=0`).
  - `scripts/phase1h1-security-tests.mjs`: **33/33 PASS** (`EXIT=0`).
  - `scripts/phase12-unified-template-registry-tests.mjs`: **7/7 PASS** (`EXIT=0`).
  - `scripts/test-project-creation-template-bundle.mjs`: **43/43 PASS** (`EXIT=0`).
  - `scripts/phase02-offline-safety-tests.mjs`: **10/10 PASS** (`EXIT=0`).

## 8. Interactive Select Verification Matrix

| Control | Component | Status | Notes / Evidence |
| --- | --- | --- | --- |
| `ai-provider-model-select` | `AiProviderSettingsModal.tsx` | **PASS** | Live browser verified in `qa-fix-06-verify.mjs`: portal `zIndex=100010` above modal, `ArrowDown` + `Enter` changed `Gemini 3 Flash (Preview)` -> `Gemini 3.1 Pro (Preview)`, Escape closed dropdown only after capture-phase fix, focus restored. Screenshot: `qa-fix-06-after-ai-model-select.png`. No real keys or paid requests. |
| `history-language-filter` + sort | `CodeHistoryPage.tsx` | **PASS** | Re-verified via `qa-fix-05-verify.mjs` (`EXIT=0`). |
| `OutputPanel` source selector | `OutputPanel.tsx` | **PASS** | Re-verified via `qa-fix-05-verify.mjs` (`Server (WebContainer Dev Server)`, `EXIT=0`). |
| `FileTimelineDiffModal` compare select | `FileTimelineDiffModal.tsx` | **PASS** | Re-verified via `e2e-phase04-timeline.mjs` (`8/8 PASS`, `EXIT=0`); Escape guard added symmetrically. |
| `session-filter-select` | `SessionManager.tsx` | **BLOCKED (UNMOUNTED)** | Zero imports anywhere in `src/`; orphaned legacy component. Verified only by TypeScript/ESLint/source inspection. |
| `session-export-format-select` | `SessionManager.tsx` | **BLOCKED (UNMOUNTED)** | Zero imports anywhere in `src/`; orphaned legacy component. |
| `snippet-type-filter` | `SnippetManager.tsx` | **BLOCKED (UNMOUNTED)** | Zero imports anywhere in `src/`; orphaned legacy component. |
| `snippet-category-filter` | `SnippetManager.tsx` | **BLOCKED (UNMOUNTED)** | Zero imports anywhere in `src/`; orphaned legacy component. |
| `snippet-sort-select` | `SnippetManager.tsx` | **BLOCKED (UNMOUNTED)** | Zero imports anywhere in `src/`; orphaned legacy component. |

## 9. Light-Theme Contrast Verification

- Root cause: `WorkbenchBottomPanel.tsx` used literal `text-[#ffffff]` on active tab, and `workbenchTheme.css` light-mode `.text-white` override darkened text inside `.bg-[#0e639c]` (`Start WebContainer`).
- Fixes:
  - `src/components/workbench/WorkbenchBottomPanel.tsx`: switched active/inactive tab colors to `--vscode-panelTitle-activeBorder`, `--vscode-panelTitle-activeForeground`, `--vscode-panelTitle-inactiveForeground`, `--vscode-focusBorder`.
  - `src/components/workbench/workbenchTheme.css`: excluded `.bg-\[\#0e639c\]` from the light-mode `.text-white` rewrite.
- Measured rendered WCAG contrast ratios (`scripts/qa-fix-06-verify.mjs`, `EXIT=0`):

| Viewport | Theme | Active Tab (`fg` / `bg` / ratio) | Start WebContainer (`fg` / `bg` / ratio) |
| --- | --- | --- | --- |
| `390x844` | light | `rgb(31, 31, 31)` / `rgb(243, 243, 243)` / **14.85:1** | `rgb(248, 250, 252)` / `rgb(14, 99, 156)` / **6.11:1** |
| `390x844` | dark | `rgb(231, 231, 231)` / `rgb(24, 24, 24)` / **14.36:1** | `rgb(248, 250, 252)` / `rgb(14, 99, 156)` / **6.11:1** |
| `1280x800` | light | `rgb(31, 31, 31)` / `rgb(243, 243, 243)` / **14.85:1** | `rgb(248, 250, 252)` / `rgb(14, 99, 156)` / **6.11:1** |
| `1280x800` | dark | `rgb(231, 231, 231)` / `rgb(24, 24, 24)` / **14.36:1** | `rgb(248, 250, 252)` / `rgb(14, 99, 156)` / **6.11:1** |

- Screenshots captured (distinct QA-FIX-06 filenames, visually inspected):
  - `docs/qa/evidence/qa-fix-06-after-ide-390-light.png`
  - `docs/qa/evidence/qa-fix-06-after-ide-390-dark.png`
  - `docs/qa/evidence/qa-fix-06-after-ide-1280-light.png`
  - `docs/qa/evidence/qa-fix-06-after-ide-1280-dark.png`
- Note: Monaco editor canvas itself remained dark in the synthetic light-theme screenshot because `setTheme()` toggled `data-theme` / `.dark` directly without invoking Monaco's internal theme switcher; shell and bottom-panel CSS tokens rendered cleanly in light mode.

## 10. Browser Zoom Results

- Tested actual 200% zoom via Chromium CDP `Emulation.setPageScaleFactor` (`pageScaleFactor: 2`), distinct from CSS viewport resizing:
  - `window.visualViewport.scale`: `2`
  - `window.visualViewport`: `640x400`
  - `dockVisible`: `true`, `editorVisible`: `true`
  - Screenshot: `docs/qa/evidence/qa-fix-06-after-ide-zoom-200.png`
  - Result: **PASS** (note: CDP `setPageScaleFactor` applies compositor pinch/page zoom rather than browser UI Ctrl+Plus reflow zoom; true desktop Ctrl+Plus reflow remains an environmental limitation of headless Playwright).

## 11. Test Result Integrity Audit

- Fixed false-pass exit handling in `scripts/coep-resource-tests.mjs` (`0/0` previously exited `0`).
- Identified and fixed Playwright `waitForFunction(async () => ...)` false-resolve defect in `scripts/e2e-phase02-offline.mjs` and `scripts/e2e-phase11a-storage-offline.mjs`.
- Remaining scripts containing `waitForFunction(async ...)` recorded for future cleanup (not rewritten outside scope):
  - `scripts/e2e-phase14-webcontainer-smoke.mjs`
  - `scripts/e2e-phase19-native-runtimes-smoke.mjs`
  - `scripts/qa-fix-04-verify.mjs` line 473 (followed by a synchronous `navigator.serviceWorker?.controller` wait after reload).
- Fixed `store.getAll` / `store.getAllKeys` silent fallback in `scripts/audit-harness.mjs` and `scripts/test-project-creation-template-bundle.mjs`.

## 12. Real Browser E2E Results

| Script | Result | Exit Code |
| --- | --- | --- |
| `scripts/coep-resource-tests.mjs` (no server `49999`) | `0/12` executed, explicit preflight error | `1` (expected) |
| `scripts/coep-resource-tests.mjs` (live `4175`) | **12/12 PASS** | `0` |
| `scripts/qa-fix-06-verify.mjs` | **PASS** (4 contrast checks, `ai-provider-model-select`, 200% zoom, 0 pageerrors) | `0` |
| `scripts/e2e-phase02-offline.mjs` | **6/6 PASS** (real UI offline Monaco edit + `Ctrl+S` + reload) | `0` |
| `scripts/e2e-phase11a-storage-offline.mjs` (5 consecutive standalone runs) | **5/5 runs: 9/9 PASS each** (0 pageerrors, 0 timeouts) | `0` x5 |
| `scripts/e2e-phase07c-advanced.mjs` (5 consecutive runs) | **5/5 runs: 5/5 PASS each** (0 `Canceled` pageerrors) | `0` x5 |
| `scripts/e2e-phase03-checkpoints.mjs` | **5/5 PASS** | `0` |
| `scripts/e2e-phase04-timeline.mjs` | **8/8 PASS** | `0` |
| `scripts/e2e-phase05-responsive.mjs` | **9/9 PASS** | `0` |

## 13. Previous Remediation Regression Results

| Script | Result | Exit Code |
| --- | --- | --- |
| `scripts/qa-fix-01-duckdb-browser-verify.mjs` | **6/6 PASS** | `0` |
| `scripts/qa-fix-02-verify.mjs` | **6/6 PASS** | `0` |
| `scripts/qa-fix-03-verify.mjs` | **4/4 PASS** | `0` |
| `scripts/qa-fix-04-verify.mjs` | **8/8 PASS** (manifest `ed-096e78c0`, 70 req / 1 opt) | `0` |
| `scripts/qa-fix-05-verify.mjs` (scratch `OUT_DIR`, PNGs preserved) | **PASS** (36 matrix rows, 0 pageerrors) | `0` |

## 14. Automated Test Results

| Script | Result | Exit Code |
| --- | --- | --- |
| `scripts/audit-headers.mjs` | **14/14 PASS** | `0` |
| `scripts/audit-routes.mjs` | **11/11 PASS** | `0` |
| `scripts/audit-pwa-migration.mjs` | **11/11 PASS** | `0` |
| `scripts/phase1h-security-acceptance-tests.mjs` | **21/21 PASS** (0 `getAll` warnings) | `0` |
| `scripts/phase1h1-security-tests.mjs` | **33/33 PASS** | `0` |
| `scripts/phase12-unified-template-registry-tests.mjs` | **7/7 PASS** | `0` |
| `scripts/test-project-creation-template-bundle.mjs` | **43/43 PASS** | `0` |
| `scripts/phase02-offline-safety-tests.mjs` | **10/10 PASS** | `0` |
| `scripts/phase03-checkpoint-tests.mjs` | **8/8 PASS** | `0` |
| `scripts/phase07-multi-project-tests.mjs` | **17/17 PASS** | `0` |
| `scripts/phase07c-advanced-tests.mjs` | **5/5 PASS** | `0` |
| `scripts/phase11a-storage-offline-tests.mjs` | **15/15 PASS** | `0` |
| `scripts/editor-persistence-tests.mjs` | **40/40 PASS** | `0` |
| `scripts/workspace-reliability-tests.mjs` | **25/25 PASS** | `0` |
| `scripts/workspace-coordination-tests.mjs` | **13/13 PASS** | `0` |

## 15. Build and Static Quality Gates

- `npm run typecheck`: `EXIT=0` (0 errors).
- `npm run lint`: `EXIT=0` (**0 errors, 129 warnings**).
- `npm run verify:deploy`: `EXIT=0` (7/12 functions, 11 rewrites, 7 COOP/COEP header rules).
- `NODE_ENV=production npm run build`: `EXIT=0` (`75,985 ms`, manifest `ed-096e78c0`, `70` required / `1` optional).
- `npm run verify:bundle`: `EXIT=0` (`index-Cyuf5ciM.js` `324.0 kB` / `91.6 kB` gzip; `react-core-DeHNEImH.js` `243.9 kB` / `80.1 kB` gzip; **TOTAL JS `567.9 kB` / `171.6 kB` gzip**; **TOTAL CSS `186.8 kB` / `35.9 kB` gzip**).
- `npm run audit:build-output`: `EXIT=0` (**15/15 PASS**).
- `git diff --check`: `EXIT=0`.
- Bundle comparison vs QA-FIX-05:
  - Initial JS: `567.9 kB` (unchanged, `0.0 kB`).
  - Initial gzip JS: `171.6 kB` (unchanged, `0.0 kB`).
  - Initial CSS: `186.3 kB -> 186.8 kB` (`+0.5 kB`, light-mode contrast token rules).
  - `fullstackFeature`: `786.36 kB -> 786.51 kB` (`+0.15 kB`, Escape guards + CSS variable classes).
  - Emitted CSS chunks: `3` (`index-B_hktWB_.css` `191,245 B`, `editor-Cd0CMedU.css` `130,921 B`, `terminal-DXOU9pbP.css` `2,730 B`).

### ESLint Warning Inventory (0 errors, 129 warnings)

By rule:
- `@typescript-eslint/no-explicit-any`: `113`
- `react-refresh/only-export-components`: `9`
- `react-hooks/exhaustive-deps`: `7`

Top files (legacy debt, not refactored in QA-FIX-06):
- `src/services/ai/providers/anthropicProvider.ts` (14)
- `src/services/ai/contextBudget.ts` (12)
- `src/components/CodeEditor.tsx` (8)
- `src/types/console.types.ts` (8)
- `src/components/vscode/VSCodeMode.tsx` (7)
- `src/services/externalToolsService.ts` (7)
- `src/services/formattingService.ts` (7)
- `src/components/projects/dashboardTemplatesCatalog.tsx` (6)
- `src/services/ai/providers/geminiProvider.ts` (6)
- `src/services/outputStreamingService.ts` (6)
- `src/services/performanceAnalyticsService.ts` (6)
- `src/services/debugToolsService.ts` (5)
- `src/services/screenshotService.ts` (5)
- `src/services/ai/providerRegistry.ts` (4)
- `src/services/ai/providers/mockProvider.ts` (3)
- `src/components/SessionManager.tsx` (2), `WorkbenchEditorArea.tsx` (2), `openaiCompatibleProvider.ts` (2), `builtinTools.ts` (2), `errorLogging.ts` (2), `securityService.ts` (2)

## 16. Files Created and Modified

Created (in QA-FIX-06 across session commits and working tree):
- `scripts/qa-fix-06-verify.mjs`
- `docs/qa/QA-FIX-06-REPORT.md`
- `docs/qa/evidence/qa-fix-06-after-ide-390-light.png`
- `docs/qa/evidence/qa-fix-06-after-ide-390-dark.png`
- `docs/qa/evidence/qa-fix-06-after-ide-1280-light.png`
- `docs/qa/evidence/qa-fix-06-after-ide-1280-dark.png`
- `docs/qa/evidence/qa-fix-06-after-ai-model-select.png`
- `docs/qa/evidence/qa-fix-06-after-ide-zoom-200.png`

Modified:
- `vite.config.ts` (`ignoreVary: true` on `gbcoder-app-chunks-cache`)
- `src/components/ui/vscPrimitives.tsx` (`data-vsc-select-listbox="true"` + `nativeEvent.stopImmediatePropagation()`)
- `src/components/vscode/AiProviderSettingsModal.tsx` (skip Escape close while `VscSelect` listbox is open)
- `src/components/vscode/FileTimelineDiffModal.tsx` (skip Escape close while `VscSelect` listbox is open)
- `src/components/workbench/WorkbenchBottomPanel.tsx` (theme token active/inactive tab foregrounds)
- `src/components/workbench/workbenchTheme.css` (exclude `.bg-[#0e639c]` from light-mode `.text-white` override)
- `scripts/coep-resource-tests.mjs` (preflight, strict exit, accurate routes, local COOP/COEP fixture servers)
- `scripts/e2e-phase02-offline.mjs` (real UI offline Monaco edit + Node IDB polling)
- `scripts/e2e-phase11a-storage-offline.mjs` (`openCommandAndRun`, `waitForSavedContent`, real UI offline Monaco edit)
- `scripts/audit-harness.mjs` (`store.getAll` / `store.getAllKeys`)
- `scripts/test-project-creation-template-bundle.mjs` (`store.getAll` / `store.getAllKeys`)
- `docs/qa/BUG-REGISTER.md` (appended QA-FIX-06 update)

## 17. Updated Bug Register

- Total fully fixed & verified bugs: **12** (`GB-QA-001`, `002`, `003`, `004`, `005`, `007`, `008`, `009`, `010`, `011`, `012`, `013`).
- Partially fixed: **1** (`GB-QA-006`, AI Operations History honest unavailable notice retained).
- Open: **1** (`GB-QA-014` overall remains OPEN strictly for legacy ESLint warning debt and orphaned legacy `SessionManager`/`SnippetManager` components).
- `GB-QA-014` individual sub-scopes:
  - Bundle & code splitting: **RESOLVED (QA-FIX-04)**
  - Duplicate CSS investigation: **RESOLVED (QA-FIX-04)**
  - Mobile accessibility (`GB-QA-013`): **RESOLVED (QA-FIX-05)**
  - Dialog and tab semantics: **RESOLVED (QA-FIX-05)**
  - Select migration (`9/9` native `<select>`): **RESOLVED (QA-FIX-05)**
  - Interactive select verification: **PARTIAL (4/9 live-verified; 5/9 in unmounted `SessionManager`/`SnippetManager`)**
  - Light-theme contrast (bottom-panel tab & Start WebContainer button): **RESOLVED (QA-FIX-06)**
  - E2E reliability (`Phase 11A` 5/5 + `Phase 07C` 5/5): **RESOLVED (QA-FIX-06)**
  - Actual offline UI testing (`Phase 02` + `Phase 11A` + `ignoreVary: true` fix): **RESOLVED (QA-FIX-06)**
  - Mock IndexedDB (`store.getAll` / `getAllKeys`): **RESOLVED (QA-FIX-06)**
  - Legacy ESLint warnings (`129` warnings, `0` errors): **OPEN**
- Newly discovered & fixed defects during QA-FIX-06:
  1. `Vary: Origin` Service Worker cache mismatch (`vite.config.ts` `ignoreVary: true`).
  2. `AiProviderSettingsModal` capture-phase Escape conflict with `VscSelect`.
  3. Playwright `waitForFunction(async () => ...)` false-resolve bug in `e2e-phase02-offline.mjs` and `e2e-phase11a-storage-offline.mjs`.

## 18. Remaining QA Work

- Product decisions / unimplemented scope:
  - `GB-QA-006`: decide whether to implement persistent AI operations history or permanently retire legacy copy.
  - Issue `#63`: broader engine-level read-only SQL enforcement.
  - Restore Monaco `occurrencesHighlight` after upgrading past `monaco-editor@0.52.2`.
  - Phase 11B `#91` and `#69`: not implemented.
  - Orphaned `SessionManager.tsx` and `SnippetManager.tsx`: decide whether to mount or remove (5 `VscSelect` controls).
- Test/lint debt:
  - `129` legacy ESLint warnings (`113` `no-explicit-any`, `9` `only-export-components`, `7` `exhaustive-deps`).
  - Two out-of-scope smoke scripts (`e2e-phase14-webcontainer-smoke.mjs`, `e2e-phase19-native-runtimes-smoke.mjs`) still contain `waitForFunction(async ...)`.
- Environmental limitations:
  - True desktop `Ctrl+Plus` reflow zoom was not automated; CDP `Emulation.setPageScaleFactor: 2` (compositor zoom) was verified.
  - External third-party providers (GitHub live API, Supabase, paid AI inference, Vercel/Netlify live deploys) were not invoked.

## 19. Final Recommendation

**READY FOR FINAL QA FOLLOW-UP**. All P0/P1/P2 defects (`GB-QA-001` through `GB-QA-013`, excluding partial `GB-QA-006`) are fixed and verified, including the newly discovered `Vary: Origin` offline SW cache bug and `AiProviderSettingsModal` Escape conflict. Phase 11A passed 5/5 consecutive standalone runs, Phase 07C passed 5/5 consecutive runs, COEP passes 12/12 live and exits `1` when the server is absent, and all 20+ regression/audit suites pass with `0` TypeScript errors and `0` ESLint errors. Remaining items are explicitly scoped follow-up decisions (`GB-QA-006`, orphaned components, `129` legacy ESLint warnings, `#63`, Monaco upgrade, Phase 11B).

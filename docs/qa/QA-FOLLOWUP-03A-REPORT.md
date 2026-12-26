# QA-FOLLOWUP-03A — Snippet Hardening & Test Integrity

## 1. Executive Summary

- Overall status: **COMPLETE** (with environment-limited runtime smoke timeouts and native keyboard reflow zoom documented honestly below).
- Findings resolved:
  1. `SnippetManagerModal.tsx` accessible dialog semantics, `autoFocus` + `requestAnimationFrame` initial-focus guard, `Tab` / `Shift+Tab` focus trap, `Escape` dropdown-before-modal guard, and safe focus restoration avoiding unmounted Command Palette elements.
  2. Root cause fix in `VSCodeMode.tsx` `CommandPalette` `onClose`: prevented unconditional `setTimeout(() => editorRef.current?.focus(), 20)` from stealing focus away from newly opened or lazy-loading modals (`isSnippetManagerOpenRef.current` + open `[role="dialog"], [role="alertdialog"]` guard).
  3. Accessible `tablist` / `tab` / `tabpanel` navigation (`aria-selected`, `aria-controls`, `aria-labelledby`, roving `tabIndex`, `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`/`Home`/`End`) in `SnippetManagerModal.tsx`.
  4. Accessible `List view` / `Grid view` toggle group (`role="group"`, `aria-label`, `aria-pressed`, `type="button"`, `focus-visible` ring) and `Clear search` accessible name in `SnippetManager.tsx`.
  5. Replaced misleading `Replace All` label with `Replace Current File` in both the snippet action menu and card quick-action button, paired with an accessible in-app `role="alertdialog"` confirmation naming both the target file and project name, plus Monaco `executeEdits` + `pushUndoStop()` undo support when targeting the active editor model.
  6. Replaced the tautological `originProjectId` check in `VSCodeMode.tsx` with pure, unit-tested `validateSnippetMutationScope()` in `src/services/snippets/snippetStorage.ts`, checking live `effectiveProjectIdRef.current`, `activePathMirrorRef.current`, model disposed state, and model URI across Quick Insert and Replace Current File (including delayed confirmation dialogs).
  7. Corrected `docs/SNIPPET_MANAGER.md` and the canonical English blog entry in `apps/marketing/src/i18n/blog.ts` (`reusable-code-snippets-and-developer-velocity`) to match real Command Palette modal, `localStorage` (`gb-coder-snippets`), and non-IntelliSense plain-text behavior.
  8. Promoted previous scratch tests into maintained repository suite `scripts/qa-followup-03a-verify.mjs` covering unit guards, static async-polling audit, polling false-pass regression test, Scenarios A-E, and distinct `docs/qa/evidence/qa-followup-03a-*.png` screenshots.
  9. Eliminated all 3 remaining multiline `waitForFunction(async ...)` defects in `scripts/qa-fix-04-verify.mjs:473`, `scripts/e2e-phase14-webcontainer-smoke.mjs:150`, and `scripts/e2e-phase19-native-runtimes-smoke.mjs:193`. (Also fixed the wrong 2nd-arg `{ timeout }` option passed to `waitForFunction` in `qa-fix-04-verify.mjs:476,478`.)
- Remaining findings:
  - `GB-QA-014` remains **OPEN** solely for the `129` legacy ESLint warnings (`QA-FOLLOWUP-03B`).
  - The 8 non-English translated locales of `reusable-code-snippets-and-developer-velocity` in `apps/marketing/src/i18n/blog.ts` retain legacy marketing text pending localization sync.
  - Native desktop `Ctrl+Plus` keyboard reflow zoom could not be driven in headless Chromium (`changed: false`); CDP `Emulation.setPageScaleFactor` 200% remains verified in `qa-fix-06-verify.mjs`.
  - Real WebContainer (`e2e-phase14-webcontainer-smoke.mjs --local-dist`) and native WASM runtimes (`e2e-phase19-native-runtimes-smoke.mjs`) both reached `120s` timeout in this headless environment (`BLOCKED / TIMEOUT`).

## 2. Repository Baseline

- Branch: `main`
- Starting commit: `df3e3d07` (`docs: add QA audit bug register and follow-up report`, immediately after `4e6f660f`)
- Latest workspace auto-commit observed during execution: `1a8c626d` (intermediate edits auto-committed by workspace tooling: `93ff414e`, `ee9c0f8e`, `edb7dc48`, `15569a71`, `2b253188`, `1a8c626d`; no manual `git commit`/`push`/`merge` performed by agent)
- Initial baseline metrics confirmed: `0` TypeScript errors, `0` ESLint errors, `129` ESLint warnings (`113` `@typescript-eslint/no-explicit-any`, `9` `react-refresh/only-export-components`, `7` `react-hooks/exhaustive-deps`), initial JS `568.5 kB / 171.7 kB` gzip, initial CSS `186.9 kB / 35.9 kB` gzip.
- Preserved: All QA-FIX-01 through QA-FOLLOWUP-02 fixes, `occurrencesHighlight: 'off'`, duplicate `workbenchTheme.css` removal, `ignoreVary: true` SW cache rule, untouched legacy `SessionManager.tsx` / `sessionDataService.ts`, and all historical screenshots (restored via `git checkout` after regression reruns).

## 3. Before-Fix Reproduction

1. **Modal tabs / list-grid toggles**: Confirmed in `SnippetManagerModal.tsx:190-215` (plain buttons, no `role="tablist"`/`role="tab"`/`role="tabpanel"`/`aria-selected`/roving `tabIndex`) and `SnippetManager.tsx:546-567` (list/grid buttons had `title` only, no `aria-label` or `aria-pressed`).
2. **Modal focus trap & initial focus steal**: `SnippetManagerModal.tsx` had no `Tab`/`Shift+Tab` trap or close focus restore; additionally, first live run of `scripts/qa-followup-03a-verify.mjs` failed on `initialFocusLabel`: expected `'Close Snippet Manager dialog'`, actual `'Editor content'` because `VSCodeMode.tsx:4833` `CommandPalette` `onClose` unconditionally ran `setTimeout(() => editorRef.current?.focus(), 20)`.
3. **Replace All label**: `SnippetManager.tsx:708` rendered `Replace All`, calling the same single-file `onLoad` handler as card `Replace` (`SnippetManager.tsx:790`).
4. **Tautological ownership check**: `VSCodeMode.tsx:4469-4470` executed `const originProjectId = effectiveProjectId; if (effectiveProjectId !== originProjectId) return;` (always false).
5. **Marketing doc drift**: `apps/marketing/src/i18n/blog.ts:262-310` claimed Monaco IntelliSense prefixes, tab stops (`$1`/`$2`), dynamic variables (`$CURRENT_YEAR`, `$TM_FILENAME`), and IndexedDB storage instead of Command Palette modal + `localStorage` (`gb-coder-snippets`).
6. **Scratch-only extended coverage**: `verify-snippet-offline.mjs` and `verify-snippet-extra.mjs` lived only in the artifact scratch directory.
7. **Remaining async `waitForFunction` defects**: Multiline regex scan across `scripts/*.mjs` found exactly 3 remaining instances:
   - `scripts/e2e-phase14-webcontainer-smoke.mjs:150`
   - `scripts/e2e-phase19-native-runtimes-smoke.mjs:193`
   - `scripts/qa-fix-04-verify.mjs:473` (plus `{ timeout }` passed as 2nd `arg` instead of 3rd `options` at lines `476` and `478`).

## 4. Snippet Accessibility Remediation

- `src/components/vscode/SnippetManagerModal.tsx`:
  - Preserved `role="dialog"`, `aria-modal="true"`, `aria-labelledby="snippet-manager-modal-title"`, and `aria-label="Close Snippet Manager dialog"`.
  - Added `autoFocus` on close button plus `useEffect` + `requestAnimationFrame` guard ensuring focus lands inside the modal even after lazy `<Suspense>` mounting.
  - Added `Tab` / `Shift+Tab` focus trap over visible focusable controls (ignoring `[data-vsc-select-listbox="true"]` portal menus).
  - Preserved `Escape` guard so an open `VscSelect` listbox closes first; second `Escape` closes the modal and restores focus via `requestAnimationFrame` to the surviving non-palette element or `onRestoreFocus` (`editorRef.current?.focus()`).
  - Added full ARIA tab semantics (`role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-selected`, `aria-controls`, `aria-labelledby`, roving `tabIndex`, `ArrowRight`/`ArrowDown`/`ArrowLeft`/`ArrowUp`/`Home`/`End`).
  - Replaced `hidden` file input class with `sr-only` and `focus-within:ring-2` on the `Import` label so keyboard users can reach and see focus on `Import`.
- `src/components/SnippetManager.tsx`:
  - Added `role="group"`, `aria-label="Snippet layout view"`, `type="button"`, `aria-label`, `aria-pressed`, `data-testid="snippet-view-list"` / `"snippet-view-grid"`, and `focus-visible` rings on layout toggle buttons.
  - Added `type="button"`, `aria-label="Clear search"`, and `focus-visible` ring on search clear button.
- `src/components/vscode/VSCodeMode.tsx`:
  - Added `isSnippetManagerOpenRef` mirror and guarded `CommandPalette` `onClose` `setTimeout` against both `isSnippetManagerOpenRef.current` and any open `[role="dialog"], [role="alertdialog"]`.

## 5. Replacement Semantics and Project Isolation

- Labels updated: menu `Replace All` -> `Replace Current File`; card `Replace` -> `Replace Current File` (`aria-label="Replace current file with <name>"`).
- In-app accessible confirmation (`role="alertdialog"`, `data-testid="snippet-replace-confirm-dialog"`): names exact `targetPath`, `originProjectName` (fixed from invalid `project.name` caught by `typecheck` to `projectName`), and `snippetName`; `Cancel` focused initially; `Escape` dismisses cleanly and focuses Monaco; `Replace File` applies the mutation.
- Pure validation helper `validateSnippetMutationScope(scope, live)` added to `src/services/snippets/snippetStorage.ts`:
  - Rejects `project-mismatch`, `missing-target`, `active-file-mismatch`, `model-disposed`, and `model-uri-mismatch`.
- Both `onInsertSnippet` and `onLoadSnippet` / `confirmPendingSnippetReplace` revalidate against live `effectiveProjectIdRef.current`, `activePathMirrorRef.current`, `projectFilesMirrorRef.current`, `model.isDisposed()`, and `model.uri.toString()`.
- Active-target replacements use Monaco `executeEdits('snippet-replace', ...)` + `pushUndoStop()` so `Ctrl+Z` reverts cleanly.
- Project switching (`useEffect([effectiveProjectId])`) automatically clears `isSnippetManagerOpen` and `pendingSnippetReplace`, backed up by live ref validation at mutation time.
- User-level `gb-coder-snippets` storage scope preserved unchanged; deleting/editing snippets never mutates project files.

## 6. Legacy Session Manager Verification

- Confirmed `src/components/SessionManager.tsx` and `src/services/sessionDataService.ts` remain untouched on disk, unmounted, with zero external imports in `src/`.
- Confirmed absent from production `dist/app/assets/` (verified by `scripts/qa-followup-02-verify.mjs` Unit 5 and `scripts/qa-followup-03a-verify.mjs` Unit 3, including scanning emitted JS bundles for `console-current-session` and `console-saved-sessions`).
- Distinct from Disposable Guest Session issue `#91` (Phase 11B, not implemented).
- Recommended retirement remains separate pending explicit user authorization.

## 7. Documentation Corrections

- Updated `docs/SNIPPET_MANAGER.md`: documented `Replace Current File` single-file target mapping, accessible confirmation dialog, `tablist`/`aria-pressed` keyboard accessibility, project/model mutation guards, exact export filename (`polyglot-snippets-YYYY-MM-DD.json`), offline `gbcoder-app-chunks-cache` support, and explicit non-support for Monaco IntelliSense prefix expansion, tab stops, and dynamic variables.
- Updated English entry `reusable-code-snippets-and-developer-velocity` in `apps/marketing/src/i18n/blog.ts` (replaced unsupported IntelliSense prefix, tab stops, dynamic variables, and IndexedDB claims with genuine Command Palette modal, `localStorage` `gb-coder-snippets`, `Quick Insert`, `Replace Current File`, JSON import/export, offline prep, and safety limits).
- `src/components/pages/CookiePolicyPage.tsx:88-95` verified already accurate (`gb-coder-snippets`).
- Non-English translated locales (`es`, `nl`, `fr`, `ja`, `ko`, `zh`, `ru`, `pt`) in `blog.ts` left unchanged to avoid unreviewed machine translations; tracked in Section 19.

## 8. Persistent Snippet Regression Coverage

- Added maintained repository test script: `scripts/qa-followup-03a-verify.mjs`.
- Consolidates and extends the prior scratch scripts (`verify-snippet-offline.mjs`, `verify-snippet-extra.mjs`) with:
  - Unit 1: `validateSnippetMutationScope` (6/6 cases).
  - Unit 2: Zero `waitForFunction(async ...)` across `scripts/*.mjs`.
  - Unit 3: Legacy `SessionManager` & unscoped keys absent from `dist/app/assets/`.
  - Unit 4: `pollUntil` async polling integrity regression (delayed true does not pass early; persistent false throws `POLL_TIMEOUT` with diagnostics).
  - Scenario A: Dialog semantics, initial focus, `tablist` Arrow/Home/End nav, list/grid `aria-pressed`, `Tab`/`Shift+Tab` trap, `VscSelect` `Escape` guard, focus restore avoiding Command Palette.
  - Scenario B: Single-language CSS import, malformed JSON alert rejection, `Copy`, `Edit`, `Replace Current File` label (0 `Replace All`), confirm dialog cancel/confirm, `Ctrl+Z` undo.
  - Scenario C: Quick Insert, Project A/B IDB isolation, project-switch race cancelling pending replacement.
  - Scenario D: `1280x800` & `390x844` light/dark themes, dropdown stacking, zero outer overflow, 5 distinct screenshots.
  - Scenario E: Live SW `Prepare Selected` -> `SnippetManagerModal` cached in `gbcoder-app-chunks-cache` (`HTTP 200`) -> `setOffline(true)` cold open -> offline snippet creation -> offline reload persistence -> project file untouched.

## 9. Async Polling Test Integrity

- `scripts/qa-fix-04-verify.mjs:471-485`: Replaced `waitForFunction(async () => ...)` with deterministic Node-side bounded polling over `getRegistration('/app/')` and fixed `{ timeout: 15000 }` argument position on `controller` wait.
- `scripts/e2e-phase14-webcontainer-smoke.mjs:150-157`: Removed spurious `async` from synchronous `document.querySelectorAll(...)` predicate.
- `scripts/e2e-phase19-native-runtimes-smoke.mjs:191-235`: Replaced `waitForFunction(async () => ...)` IndexedDB check with bounded Node-side polling emitting row count / error diagnostics on timeout.
- Verified `0` `waitForFunction(\s*async\b` matches remain across `scripts/*.mjs` (`PASS UNIT 2`).
- Verified `pollUntil` does not false-pass on unresolved/false async predicates (`PASS UNIT 4`).

## 10. Runtime Smoke Test Results

- `TEMPLATES_DIST_EXISTS=True` (`C:\Users\Girish Lade\OneDrive\Desktop\GB-CODER-TEMPLATES\dist`).
- `node scripts/e2e-phase14-webcontainer-smoke.mjs --local-dist`: **BLOCKED / TIMEOUT (`120s`)** — printed `[Phase 14 E2E] Preview server ready on http://localhost:4199 (localDist=true)` and did not complete real WebContainer boot + `npm install` within the 120s cap (no false PASS).
- `node scripts/e2e-phase19-native-runtimes-smoke.mjs`: **BLOCKED / TIMEOUT (`120s`)** — printed `[Phase 19 E2E] Preview server ready on http://localhost:4203` and did not complete remote ZIP runtime download/boot within the 120s cap (no false PASS).
- Orphaned listener check on ports `4199` and `4203`: none remaining.

## 11. Desktop Reflow Zoom Verification

- Executed native keyboard zoom probe in Playwright headless Chromium (`1280x800`):
  - `CTRL_PLUS_PROBE {"before":{"iw":1280,"dpr":1,"vvs":1},"after":{"iw":1280,"dpr":1,"vvs":1},"changed":false}`
- Result: **NOT RUN / ENVIRONMENT-LIMITED**. Headless Chromium ignores native `Control+Equal` browser UI reflow zoom. CDP `Emulation.setPageScaleFactor` 200% scaling remains verified separately in `scripts/qa-fix-06-verify.mjs` (`scale: 2`, `vw: 640`, `vh: 400`, dock and editor visible), and is not claimed as native desktop reflow zoom.

## 12. Offline and Lazy-Loading Verification

- Offline editor manifest (`dist/app/offline-editor-manifest.json`): `buildId: "ed-c19b2711"`, **`72` required** (includes `/app/assets/SnippetManagerModal-BcwZ_qYq.js`), **`1` optional** (`ts.worker-GiuzCapM.js`).
- `ignoreVary: true` cache matching remains strictly scoped to `gbcoder-app-chunks-cache`.
- `scripts/qa-followup-03a-verify.mjs` Scenario E verified live: `SnippetManagerModal-BcwZ_qYq.js` cached (`HTTP 200`), cold-opened offline without prior online open, snippet created offline, persisted across offline reload, project file untouched.
- `scripts/qa-fix-04-verify.mjs` verified `SnapshotManagerModal` and `FileTimelinePanel` absent on IDE startup, lazy-loaded on demand, and working offline (`EXIT=0`).
- `scripts/e2e-phase02-offline.mjs` (`6/6 PASS`) and `scripts/e2e-phase11a-storage-offline.mjs` (`9/9 PASS`) verified real UI Monaco offline edit + `Ctrl+S` + offline reload.

## 13. Real Browser E2E Results

- `scripts/qa-followup-03a-verify.mjs`: **PASS (`EXIT=0`, `0` pageerrors)**
  - Unit 1-4: **PASS**.
  - Scenario A: **PASS** (note: immediate post-detach probe printed `{"inPalette":false,"tag":"BODY","inMonaco":false}` because focus restoration runs inside `requestAnimationFrame(() => restoreFocus())` right after modal unmount; `inPalette: false` confirmed).
  - Scenario B: **PASS**.
  - Scenario C: **PASS**.
  - Scenario D: **PASS**.
  - Scenario E: **PASS**.
- Distinct evidence screenshots visually inspected:
  - `docs/qa/evidence/qa-followup-03a-snippets-desktop-light.png`
  - `docs/qa/evidence/qa-followup-03a-snippets-desktop-dark.png`
  - `docs/qa/evidence/qa-followup-03a-snippets-390-light.png`
  - `docs/qa/evidence/qa-followup-03a-snippets-390-dark.png`
  - `docs/qa/evidence/qa-followup-03a-replace-confirm.png`

## 14. Automated and Regression Test Results

All ran against fresh production `dist/` (`buildId: "ed-c19b2711"`):

| Script | Result | Exit |
| --- | --- | :---: |
| `scripts/qa-followup-03a-verify.mjs` | Unit 1-4 + Scenarios A-E PASS (`0` pageerrors) | `0` |
| `scripts/qa-followup-02-verify.mjs` | Unit 1-5 + Scenarios A-E PASS (`0` pageerrors) | `0` |
| `scripts/qa-followup-01-verify.mjs` | Unit 1-7 + Scenarios A-G PASS (`0` pageerrors) | `0` |
| `scripts/qa-fix-04-verify.mjs` | Manifest + Scenarios A-F PASS | `0` |
| `scripts/qa-fix-05-verify.mjs` | 36 matrix rows PASS (`0` pageerrors) | `0` |
| `scripts/qa-fix-06-verify.mjs` | Contrast (`14.85:1` / `14.36:1` / `6.11:1`), `ai-provider-model-select`, CDP 200% zoom PASS | `0` |
| `scripts/phase07-multi-project-tests.mjs` | `17/17 PASS` | `0` |
| `scripts/e2e-phase07c-advanced.mjs` | `5/5 PASS` | `0` |
| `scripts/editor-persistence-tests.mjs` | `40/40 PASS` | `0` |
| `scripts/workspace-reliability-tests.mjs` | `25/25 PASS` | `0` |
| `scripts/phase11a-storage-offline-tests.mjs` | `15/15 PASS` | `0` |
| `scripts/e2e-phase11a-storage-offline.mjs` | `9/9 PASS` | `0` |
| `scripts/e2e-phase02-offline.mjs` | `6/6 PASS` | `0` |
| `scripts/audit-routes.mjs` | `11/11 PASS` | `0` |
| `scripts/audit-headers.mjs` | `14/14 PASS` | `0` |
| `scripts/e2e-phase14-webcontainer-smoke.mjs --local-dist` | BLOCKED / TIMEOUT (`120s` cap) | timeout |
| `scripts/e2e-phase19-native-runtimes-smoke.mjs` | BLOCKED / TIMEOUT (`120s` cap) | timeout |

Historical screenshots (`qa-fix-05-*.png`, `qa-fix-06-*.png`, `qa-followup-01-*.png`, `qa-followup-02-*.png`) were restored via `git checkout` after regression reruns.

## 15. Build and Static Quality Gates

- `npm run typecheck`: `EXIT=0` (`0` errors; initial failure `project.name` -> `projectName` in `VSCodeMode.tsx:4623` fixed and re-verified)
- `npm run lint`: `EXIT=0` (`0` errors, **`129` warnings** — zero new warnings)
- `npm run verify:deploy`: `EXIT=0` (`7/12` functions, valid `vercel.json`, `11` rewrites, `7` COOP/COEP header rules)
- `$env:NODE_ENV='production'; npm run build`: `EXIT=0` (`74,308 ms`)
- `npm run verify:bundle`: `EXIT=0`
  - `index-KjPTyYew.js`: `324.4 kB` / `91.6 kB` gzip
  - `react-core-HhDRawtY.js`: `244.1 kB` / `80.1 kB` gzip
  - Total initial JS: **`568.5 kB` / `171.7 kB` gzip** (unchanged vs QA-FOLLOWUP-02)
  - Total initial CSS: **`187.3 kB` / `35.9 kB` gzip** (`+0.4 kB` raw / `0.0 kB` gzip)
- `npm run audit:build-output`: `15/15 PASS` (`EXIT=0`)
- `git diff --check`: `EXIT=0`

## 16. Files Created and Modified

Created:
- `scripts/qa-followup-03a-verify.mjs`
- `docs/qa/QA-FOLLOWUP-03A-REPORT.md`
- `docs/qa/evidence/qa-followup-03a-snippets-desktop-light.png`
- `docs/qa/evidence/qa-followup-03a-snippets-desktop-dark.png`
- `docs/qa/evidence/qa-followup-03a-snippets-390-light.png`
- `docs/qa/evidence/qa-followup-03a-snippets-390-dark.png`
- `docs/qa/evidence/qa-followup-03a-replace-confirm.png`

Modified:
- `src/services/snippets/snippetStorage.ts` (`validateSnippetMutationScope` + types)
- `src/components/vscode/SnippetManagerModal.tsx` (ARIA `tablist`/`tab`/`tabpanel`, focus trap, `autoFocus` + `rAF` focus guard, safe focus restore, `sr-only` import input, mutation scope capture)
- `src/components/SnippetManager.tsx` (`Replace Current File` labels, `List view` / `Grid view` `aria-label` + `aria-pressed`, `Clear search` `aria-label`)
- `src/components/vscode/VSCodeMode.tsx` (`effectiveProjectIdRef`, `isSnippetManagerOpenRef`, `CommandPalette` `onClose` modal focus guard, `validateSnippetMutationScope` enforcement, in-app `snippet-replace-confirm-dialog`, active-editor undoable `executeEdits`)
- `docs/SNIPPET_MANAGER.md`
- `apps/marketing/src/i18n/blog.ts` (English `reusable-code-snippets-and-developer-velocity` entry)
- `scripts/qa-fix-04-verify.mjs`
- `scripts/e2e-phase14-webcontainer-smoke.mjs`
- `scripts/e2e-phase19-native-runtimes-smoke.mjs`
- `docs/qa/BUG-REGISTER.md`

## 17. Updated Bug Register

Updated `docs/qa/BUG-REGISTER.md` with append-only **QA-FOLLOWUP-03A Remediation Update** preserving full prior history.

- Fixed & verified original bugs: **`13/14`** (`GB-QA-001`..`013`).
- Partially fixed bugs: **`0`**.
- Open bugs: **`1`** (`GB-QA-014` solely for `129` legacy ESLint warnings, assigned to `QA-FOLLOWUP-03B`).
- All QA-FOLLOWUP-03A sub-scopes tracked explicitly: modal a11y, control semantics, replacement naming, project ownership validation, documentation accuracy (EN complete / 8 locales pending sync), persistent regression coverage, async test integrity, desktop reflow zoom (env-limited), and warning debt.

## 18. Remaining ESLint Warning Inventory

Exact measured total: **`129` warnings, `0` errors** (unchanged vs QA-FOLLOWUP-02):
- `@typescript-eslint/no-explicit-any`: **`113`**
- `react-refresh/only-export-components`: **`9`**
- `react-hooks/exhaustive-deps`: **`7`**

## 19. Remaining Limitations

- **QA-FOLLOWUP-03B**: `129` legacy ESLint warnings remain open.
- **Translated blog locales**: 8 non-English entries of `reusable-code-snippets-and-developer-velocity` in `apps/marketing/src/i18n/blog.ts` (`es`, `nl`, `fr`, `ja`, `ko`, `zh`, `ru`, `pt`) still contain legacy snippet copy awaiting localization review.
- **Scenario A post-detach timing**: Immediate check after `modal.waitFor({ state: 'detached' })` sees `tag: "BODY"` before `requestAnimationFrame(() => restoreFocus())` executes; Monaco focus lands one frame later.
- **Desktop reflow zoom**: Headless Chromium ignores native `Control+Equal` reflow zoom (`changed: false`). Needs interactive desktop browser verification.
- **Runtime smoke tests**: `e2e-phase14-webcontainer-smoke.mjs --local-dist` and `e2e-phase19-native-runtimes-smoke.mjs` timed out at `120s` in this headless environment (`BLOCKED / TIMEOUT`).
- **Ongoing retained items**: Restore Monaco `occurrencesHighlight` after upgrading past `monaco-editor@0.52.2`; Issue `#63` broader engine-level read-only SQL enforcement; external live integration verification (paid BYOK keys, live Supabase, live Redis/GitHub); optional authorized retirement of `SessionManager.tsx` / `sessionDataService.ts`; Phase 11B (`#91` and `#69`).

## 20. Final Recommendation

**READY FOR QA-FOLLOWUP-03B**

All QA-FOLLOWUP-03A engineering, accessibility, replacement-naming, project-isolation, documentation, maintained-test, and async-polling-integrity requirements are implemented and verified against a fresh production build (`ed-c19b2711`) with `0` TypeScript errors, `0` ESLint errors, `129` unchanged ESLint warnings, `568.5 kB / 171.7 kB` gzip initial JS, `15/15` build output checks, `11/11` route checks, `14/14` header checks, `qa-followup-03a-verify.mjs` `EXIT=0`, and all 14 local regression suites passing (`0` failures, `0` pageerrors). Remaining items are cleanly isolated to `QA-FOLLOWUP-03B` (ESLint warnings) and documented environment/localization follow-ups.

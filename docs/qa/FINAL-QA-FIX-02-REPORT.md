# GB Coder — FINAL-QA-FIX-02 Report
## External Library Manager & Keyboard Shortcuts Help Completion

## 1. Executive Summary
`FINAL-QA-FIX-02` resolved both actionable local defects identified during `FINAL-QA-FIX-01`: **`GB-QA-021`** (`ExternalLibraryManager`, `F-CORE-21c`) and **`GB-QA-022`** (`KeyboardShortcutsHelp`, `F-CORE-21d`). With all active subfeatures verified (`F-CORE-21a`, `F-CORE-21c`, `F-CORE-21d`; legacy `F-CORE-21b` remaining `N/A OBSOLETE`), **`F-CORE-21`** is promoted from `PARTIALLY WORKING` to **`VERIFIED WORKING`**.

- **Overall status:** **COMPLETE — ALL ACTIONABLE LOCAL QA FINDINGS RESOLVED**
- **GB-QA-021 (`F-CORE-21c`):** **FIXED AND VERIFIED**
- **GB-QA-022 (`F-CORE-21d`):** **FIXED AND VERIFIED**
- **F-CORE-21:** **VERIFIED WORKING** (promoted from `PARTIALLY WORKING`)
- **Reconciled original 48-feature verification rate:** **`42 / 46 = 91.3%`** (`+1` feature / `+2.2 pp` vs `41 / 46 = 89.1%`)
- **Original bugs (`GB-QA-001`..`GB-QA-014`):** `14/14` fixed and verified, `0` reopened
- **Closed in this phase:** `GB-QA-021` (P3), `GB-QA-022` (P3)
- **Unchanged upstream findings:** `GB-QA-015` (P1, vendored `dompurify@3.4.17`, owner review required), `GB-QA-016` (P2, mitigated HTML `LineTokens`)
- **Production build:** `ed-00a0d7dd` (`npm run build`, no manual `NODE_OPTIONS`, `146,429 ms`, `EXIT=0`)
- **Recommendation:** `A. ALL ACTIONABLE LOCAL QA FINDINGS RESOLVED — OWNER REVIEW REQUIRED BEFORE PHASE 11B`

## 2. Repository Baseline
- **Branch:** `main`
- **Previous report HEAD:** `1ef3d076` (followed by `abec1c07`, which committed the revised QA docs and the previously uncommitted `scripts/e2e-project-flow.mjs` update + refreshed historical PNGs)
- **Starting HEAD observed for this phase:** `abec1c07` (clean working tree at start)
- **Intermediate commits created externally in workspace environment (no manual commit/push/deploy performed by this agent):** `6f84ee9c`, `ef62a437`, `dc1de4f5`, `521e316d`, `d9650d6b`
- **Current HEAD:** `d9650d6b`
- **Historical evidence note:** `docs/qa/evidence/final-qa-fix-01/*` and all historical QA reports remain preserved verbatim. Running `qa-fix-05-verify.mjs`, `qa-followup-02-verify.mjs`, `qa-followup-03a-verify.mjs`, and `qa-followup-04-verify.mjs` refreshed their own existing PNG outputs (recorded in `d9650d6b`). All new `FINAL-QA-FIX-02` evidence lives under `docs/qa/evidence/final-qa-fix-02/`.
- **Clean production build:** `ed-00a0d7dd`
- **Dependencies:** unchanged (`monaco-editor@0.58.0`, `@monaco-editor/react@4.7.0`, vendored `dompurify@3.4.17`)

## 3. GB-QA-021 Root Cause
Confirmed defects in `ExternalLibraryManager.tsx`, `externalLibraryService.ts`, `App.tsx`, and `staticServerAdapter.ts`:
1. Dark-theme contrast defect: legacy `bg-bright-white dark:bg-dark-gray` classes rendered a light surface with nearly invisible white text.
2. Narrow right-panel layout collapse: missing `min-w-0` squeezed current library URLs down to 1 character per line.
3. Missing persistence: `handleExternalLibrariesChange` in `App.tsx` only updated React state and dispatched an event without persisting to IndexedDB or `localStorage`.
4. Duplicate custom URLs & missing scheme validation: `addCustomLibrary` accepted duplicate URLs and arbitrary schemes.
5. Missing dialog accessibility: lacked `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, close button `aria-label`, `Escape` handler, focus trap, and focus restoration.
6. Limited reachability: mounted only inside legacy `about`/`history`/`contact` views; unreachable from active VS Code IDE.
7. Literal `\\n` escaping: `generateInjectionHTML()` in `externalLibraryService.ts:117,124` emitted literal `\n` (backslash + `n`) instead of real newline characters.
8. During verification, a real focus-restore bug was also caught and fixed: when opened from `CommandPalette`, `lastFocusedRef` captured `document.body` (`isConnected === true`), skipping `onRestoreFocus()`. Fixed in both `ExternalLibraryManager.tsx` and `KeyboardShortcutsHelp.tsx`.

## 4. Active IDE Integration
- Exposed `External Libraries: Manage External Libraries` in `VSCodeMode.tsx` Command Palette (`id: 'workbench.action.openExternalLibraries'`, section `'Project'`, keywords `['external', 'library', 'libraries', 'cdn', 'css', 'js', 'stylesheet', 'script']`).
- Lazy-loaded via `LazyChunkBoundary` + `loadIdeFeatureChunk(() => import('../ExternalLibraryManager'), ...)`, mirroring `SnippetManagerModal`.
- Confirmed `ExternalLibraryManager-D3P_qXSX.js` is emitted as a separate lazy chunk and absent from `dist/app/index.html` (`inInitialHtml: false`).
- Explicit project context shown in dialog subtitle: `Project: <name> (<type>). Saved locally per project.`
- Legacy `about`/`history`/`contact` views remain supported (using isolated `persistenceMode="legacy"` when no IndexedDB project is open).
- Project-type gating:
  - `plain` (static HTML/CSS/JS, non-native runtime): full add/remove support for preview & export.
  - `react` / `vue` / native-runtime projects: opens with clear `external-lib-unsupported-notice` explaining that CDN tag injection only applies to plain HTML/CSS/JS projects (use `package.json` / Dependencies instead) and disables Add while still allowing inspection/removal of existing records.

## 5. Project-Scoped Library Persistence
- Added optional `externalLibraries?: ExternalLibrary[]` on `ProjectRecord` in `src/services/projects/projectDatabase.ts` (zero IndexedDB schema version bump required).
- Allowlisted & sanitized `externalLibraries` in `updateProject`, `createProject`, `restoreProject`, and `duplicateProject` (deep-cloned array copy on duplicate).
- Updated `backupTypes.ts`, `backupExportService.ts`, and `backupRestoreService.ts` to preserve sanitized `externalLibraries` on backup export and drop invalid records non-fatally (via `console.warn`) during restore without failing backup restoration.
- In `src/App.tsx`:
  - Isolated legacy `gb-coder-external-libraries` (`legacyExternalLibraries`) strictly to non-project legacy views — never silently migrated into projects.
  - Derived active `externalLibraries` directly from `activeProject?.externalLibraries` when an IndexedDB project is open so Project A never leaks into Project B even for a single render frame.
  - `handleProjectExternalLibrariesChange(targetProjectId, libraries)` captures `targetProjectId` explicitly, persists via `updateProject`, updates `projectBuffersRef`, `projects`, and `activeProject` (only if still active), and returns `{ ok, error }` so storage errors surface honestly in the modal.

## 6. URL Validation and Duplicate Handling
Created zero-dependency shared validator `src/services/externalLibraryValidation.ts`:
- `validateExternalLibraryUrl`: strict HTTPS-only (`https:`), rejects empty/whitespace-only, `> 2048` chars, control chars/spaces/newlines, relative URLs, protocol-relative (`//`), `http:`, `javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, embedded credentials (`username`/`password`), and missing hostname. Preserves distinct path casing, query strings, and hashes.
- `validateNewExternalLibrary`: enforces type (`css | js`), max `50` libraries per project, and duplicate URL rejection (exact, trimmed whitespace, and case-insensitive host regardless of type).
- `sanitizeExternalLibraryRecord` / `sanitizeExternalLibraries` / `sanitizeExternalLibrariesWithReport`: drops invalid/corrupt/duplicate records safely on load, persistence, and backup restore.
- `escapeHtmlAttribute`: escapes `&`, `"`, `'`, `<`, `>`.
- Reused across `externalLibraryService.ts`, `ExternalLibraryManager.tsx`, `projectDatabase.ts`, `backupExportService.ts`, `backupRestoreService.ts`, `staticServerAdapter.ts`, `projectArchiveService.ts`, and `projectExport.ts`.

## 7. Sandbox-Safe Preview Integration
- Fixed `externalLibraryService.ts` `generateInjectionHTML()` to delegate to `generateExternalLibraryTags()`, emitting real `\n` newlines instead of literal `\\n`.
- Updated `staticServerAdapter.ts` (`buildInstrumentedStaticFallbackSrcDoc` and `buildStaticFallbackSrcDoc`) to accept optional `externalLibraries: ExternalLibrary[] = []`:
  - CSS `<link rel="stylesheet" href="..." crossorigin="anonymous">` injected inside `<head>`.
  - JS `<script src="..." crossorigin="anonymous"></script>` injected before `</body>`.
  - Deduplicates against URLs already present in user HTML.
  - Skips invalid/non-HTTPS records.
- Updated `projectArchiveService.ts` and `projectExport.ts` to reuse `generateExternalLibraryTags()`.
- **Security boundary preserved:** preview iframe remains strictly `sandbox="allow-scripts"` (no `allow-same-origin`). CSP, COOP, and COEP were **not** weakened.
- **Confirmed CSP behavior documented honestly:** parent-inherited `Content-Security-Policy` in `vercel.json` allows `script-src` from `https://cdn.jsdelivr.net`, `https://esm.sh`, `https://webr.r-wasm.org` and `style-src` from `https://fonts.googleapis.com`. Un-allowlisted origins (including `https://cdn.example.invalid`, `unpkg.com`, `cdnjs.cloudflare.com`, `code.jquery.com`, `cdn.tailwindcss.com`) are blocked inside `srcDoc` previews while persisting cleanly for standalone HTML/ZIP export.
- Local intercepted fixture verification (`scripts/final-qa-fix-02-verify.mjs`):
  - Intercepted allowlisted URLs (`https://fonts.googleapis.com/qa-fix-02-style.css`, `https://cdn.jsdelivr.net/npm/qa-fix-02-fixture/script.js`) via Playwright `ctx.route()` with CORP header and zero live internet traffic.
  - Verified CSS visibly changed `#qa-lib-badge` color (`rgb(0, 102, 204)`) and JS mutated text (`INITIAL_A` -> `QA_JS_ACTIVE`).
  - Verified removing both libraries reverted `#qa-lib-badge` (`QA_JS_ACTIVE` -> `INITIAL_A`, color reverted to `rgb(0, 0, 0)`).
  - Verified un-allowlisted `https://cdn.example.invalid/blocked-by-csp.js` remained blocked by CSP (text never became `CSP_BYPASSED`).
- Live CDN availability was intentionally **not** probed from this isolated environment.

## 8. Library Manager Accessibility
- Portaled to `document.body` (`z-[99990]`), matching `SnippetManagerModal`.
- Semantic attributes: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `aria-describedby`.
- Labeled close button (`Close External Library Manager dialog`), labeled search & URL inputs, accessible `Remove <name>` and `Copy <name> URL` buttons, `role="alert"` validation errors, `role="status"` persistence notices.
- `Escape` closes (ignoring open `VscSelect` listbox), `Tab`/`Shift+Tab` focus trap keeps focus contained, initial focus placed on Close button, and closing restores focus to invoking element or Monaco editor (ignoring `document.body` / `document.documentElement`).
- Theme-adaptive tokens replace all legacy light/dark mismatch classes (`bg-surface-raised`, `bg-surface-base`, `bg-surface-overlay`, `border-stroke-subtle`, `border-stroke-strong`, `text-content-primary`, `text-content-secondary`, `text-content-muted`, `bg-accent`, `text-danger`, `text-success`).
- Zero emoji, zero em/en dashes, zero native `<select>`, zero single-side colored accent borders.

## 9. Library Offline Verification
- Verified clear UI distinction: `"Library URLs persist locally offline, while uncached external CDN files require network access to load in preview."`
- Real-browser offline test (`scripts/final-qa-fix-02-verify.mjs`):
  1. Added library online (`qa02-plain-a`), persisted to IndexedDB.
  2. Verified persistence across full reload (`2` libraries retained in IndexedDB).
  3. Switched network offline (`ctx.setOffline(true)`).
  4. Opened External Library Manager offline: saved configuration remained readable with `0` pageerrors.
  5. Removed library while offline (`Current Libraries (1)` -> `(0)`).
  6. Reconnected and reloaded: verified removal persisted (`afterOfflineRemoveCount: 0`, `pageErrors: 0`).
- Uncached third-party scripts are **not** automatically cached by the Service Worker.

## 10. GB-QA-022 Root Cause
Confirmed defects in `KeyboardShortcutsHelp.tsx`:
1. Missing `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, close button `aria-label`, focus trap, and focus restoration.
2. Stale Standard-Editor shortcut labels displayed instead of active VS Code IDE bindings (`Ctrl+K` as primary Command Palette, `Ctrl+Shift+E` as `Open Export & Share`, `Ctrl+Shift+X` as `Explain selected code`, `Ctrl+Shift+F` as `Find and Fix`, plus nonexistent `Ctrl+Enter`, `Ctrl+Shift+S`, `Ctrl+Shift+M`).
3. Missing `VS Code IDE` Command Palette discoverability entry (`Preferences: Show Keyboard Shortcuts`).

## 11. Active Shortcut Mapping
Created shared source of truth `src/constants/keyboardShortcuts.ts` (`ACTIVE_KEYBOARD_SHORTCUTS`, `SHORTCUT_CATEGORIES`, `detectIsMac`, `formatShortcutKeys`):
- Every entry carries `id`, `category`, `keys`, `description`, `context` (`VS Code IDE` | `Global` | `Monaco Editor` | `Non-IDE views`), `platform`, and optional `availability`.
- Preserves existing `Ctrl/Cmd+Shift+E` collision resolution (`Focus Explorer` in `VS Code IDE`; `Export Project ZIP` in `Non-IDE views`).
- Lists `Ctrl/Cmd+Shift+P` as primary Command Palette in `VS Code IDE`, clarifying `Ctrl/Cmd+K` as secondary App Command Palette (`Global`).
- Lists real Monaco editor shortcuts (`Ctrl+F`, `Ctrl+H`, `Ctrl+/`, `Shift+Alt+F`, `Ctrl+Space`, `Ctrl+D`, `Alt+Click`, `Ctrl+Alt+Down/Up`, `Ctrl+Z`, `Ctrl+Y`).
- Removed all stale/nonexistent commands (`Open Export & Share`, `Explain selected code`, `Find and Fix`, `Run in Sandbox`, `Save screenshot`, `Toggle Validator`, `Ctrl+K Z`, `Run preview`).
- Guarded `VSCodeMode.tsx` global `keydown` handler so IDE shortcuts do not hijack input inside open `[role="dialog"], [role="alertdialog"]` modals, and guarded `?` in `useAppShortcuts.ts` when any dialog is already open.
- Synced `APP_SHORTCUTS` export in `src/hooks/useAppShortcuts.ts`.

## 12. Keyboard Help Accessibility
- Portaled to `document.body` (`z-[99990]`).
- `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `aria-describedby`.
- Labeled close button (`Close Keyboard Shortcuts dialog`), accessible search input with `Clear search` button, readable empty state, `Escape` close + focus trap + focus restoration to invoking control or Monaco editor.
- Added `Preferences: Show Keyboard Shortcuts` in `VSCodeMode.tsx` Command Palette.
- Theme-adaptive dark & light surfaces with context badges and responsive single/two-column layout (`min-w-0`).
- Zero emoji, zero em/en dashes, zero overflow across all 10 viewport × theme rows.

## 13. F-CORE-21 Verification
| Subfeature | Component | Status | Verification Evidence |
| --- | --- | --- | --- |
| `F-CORE-21a` | Snippet Manager (`SnippetManagerModal`) | **VERIFIED WORKING** | `qa-followup-02-verify.mjs` PASS + `qa-followup-03a-verify.mjs` PASS (Unit 1-4 + Scenarios A-E incl. cold offline, focus restore, Replace Current File, Undo, project isolation) |
| `F-CORE-21b` | Legacy `SessionManager.tsx` | **NOT APPLICABLE / OBSOLETE** | `qa-followup-02-verify` Unit 5 + `qa-followup-03a-verify` Unit 3 confirm zero imports and absent from `dist/app/assets` |
| `F-CORE-21c` | External Library Manager (`ExternalLibraryManager`) | **VERIFIED WORKING** | `final-qa-fix-02-verify.mjs`: unit PASS, `3/3` workflow, `3/3` isolation + React disabled notice, offline persist/remove PASS, `10/10` viewport×theme real dark/light matrix |
| `F-CORE-21d` | Keyboard Shortcuts Help (`KeyboardShortcutsHelp`) | **VERIFIED WORKING** | `final-qa-fix-02-verify.mjs`: unit PASS, `3/3` workflow, zero stale labels, dialog ARIA + focus trap + Escape restore, real shortcuts working, `10/10` viewport×theme real dark/light matrix |

Active umbrella **`F-CORE-21`** is therefore promoted to **`VERIFIED WORKING`**.

## 14. Automated Regression Tests
| Script | Exit | Passed | Failed | Duration (ms) |
| --- | :---: | :---: | :---: | :---: |
| `scripts/project-flow-regression-tests.mjs` | 0 | 18 | 0 | 53 |
| `scripts/editor-persistence-tests.mjs` | 0 | 40 | 0 | ~13800 |
| `scripts/workspace-reliability-tests.mjs` | 0 | 25 | 0 | 5344 |
| `scripts/workspace-coordination-tests.mjs` | 0 | 13 | 0 | 402 |
| `scripts/phase04-timeline-tests.mjs` | 0 | 5 | 0 | 242 |
| `scripts/backup-restore-tests.mjs` | 0 | 40 | 0 | 7579 |
| `scripts/final-qa-fix-02-verify.mjs` (unit) | 0 | All | 0 | <2s |

## 15. Real-Browser Regression Tests
| Script | Exit | Result | Duration (ms) |
| --- | :---: | --- | :---: |
| `scripts/e2e-project-flow.mjs` | 0 | `7/7 PASS` (`0` pageerrors; `FLOW-WC-LIVE` opt-in skipped) | 16327 |
| `scripts/e2e-phase03-checkpoints.mjs` | 0 | `5/5 PASS` | ~26000 |
| `scripts/e2e-phase04-timeline.mjs` | 0 | `8/8 PASS` (incl. `E2E 4B`) | 60171 |
| `scripts/e2e-phase05-responsive.mjs` | 0 | `9/9 PASS` | 16818 |
| `scripts/e2e-phase07-multi-project.mjs` | 0 | `PASS (0 pageerrors)` | 11629 |
| `scripts/e2e-phase07b-stabilization.mjs` | 0 | `4/4 PASS` | 8027 |
| `scripts/e2e-phase07c-advanced.mjs` | 0 | `5/5 PASS` | 9417 |
| `scripts/e2e-phase11a-storage-offline.mjs` | 0 | `9/9 PASS` (after `:4197` port conflict cleared) | 60901 |
| `scripts/qa-followup-02-verify.mjs` | 0 | `ALL PASS` | 34127 |
| `scripts/qa-followup-03a-verify.mjs` | 0 | `ALL PASS` (incl. cold offline) | 43870 |
| `scripts/qa-followup-04-verify.mjs` | 0 | `5/5 lifecycle + Scenario E offline PASS (pageErrors=0)` | 151311 |

Note on `scripts/final-qa-fix-01-verify.mjs`: not executed unpatched because its Task D/E assertions were written to observe the pre-fix defects (`closedByEscape: false`, `allowsDuplicateCustomUrl: true`, stale labels). Dashboard (`GB-QA-020`) was re-verified via `e2e-phase06-dashboard.mjs` (`3/3` clean PASS).

## 16. Repeated Test Matrix
| Suite | Required | Passed | Failed | Durations (ms) | Notes |
| --- | :---: | :---: | :---: | --- | --- |
| External Library Manager workflow (`final-qa-fix-02-verify.mjs`) | 3 | **3** | 0 | 97s combined | Initial attempts caught CSS `:r0:` selector, `document.body` focus-restore bug (fixed!), and CSP allowlist finding |
| Multi-project library isolation + React disabled notice | 3 | **3** | 0 | included above | `libsA=1`, `libsB=1`, `reactDisabled=true`, `0` pageerrors |
| Keyboard Shortcuts Help workflow (`final-qa-fix-02-verify.mjs`) | 3 | **3** | 0 | included above | Zero stale labels, search/empty/clear, focus trap/restore, real shortcuts verified |
| Responsive & theme matrix (5 viewports × 2 themes, `--only-matrix`) | 10 | **10** | 0 | 44s | Verified real `dark` root class (`gbcoder_theme`); `0` overflow; `urlBoxWidth` 192–608px |
| `scripts/e2e-phase06-dashboard.mjs` (clean uncontended) | 3 | **3** | 0 | `30937, 34179, 28974` | Parallel attempt earlier: runs 1 & 3 PASS, run 2 `page.goto` timeout under CPU contention |
| `scripts/qa-fix-05-verify.mjs` (clean uncontended) | 3 | **3** | 0 | `18044, 18568, 17093` | Parallel attempt earlier: runs 1 & 2 timed out waiting for `history-language-filter`, run 3 PASS (`25195ms`) |

## 17. Static and Production Build Results
| Gate | Exit | Measured Output |
| --- | :---: | --- |
| `npm run typecheck` | 0 | `0` errors |
| `npx tsc --noEmit -p tsconfig.node.json` | 0 | `0` errors |
| `npm run lint` | 0 | `0` errors, `0` warnings |
| `npx eslint . -f json` | 0 | `845` files, `0` errors, `0` warnings |
| `npm run verify:deploy` | 0 | `7/12` functions, `11` rewrites, `7` COOP/COEP rules |
| `npm run build` (no manual `NODE_OPTIONS`) | 0 | `146,429 ms`, Vite `1m 53s` |
| `npm run verify:bundle` | 0 | `TOTAL JS 577.7 kB` (`174.7 kB` gzip); `TOTAL CSS 185.4 kB` (`35.6 kB` gzip) |
| `npm run audit:build-output` | 0 | `15/15 PASS` |
| `git diff --check` | 0 | clean |

## 18. Security Audit Results
- `npm audit --omit=dev --json`: `1` moderate, `1` high, `0` critical, `2` total (`GB-QA-015` unchanged).
- `npm audit --json`: `1` moderate, `1` high, `0` critical, `2` total (`GB-QA-015` unchanged).
- `npm --prefix apps/marketing audit --json`: `0` vulnerabilities.
- Strict iframe sandboxing (`sandbox="allow-scripts"`), CSP, COOP, and COEP remain completely intact.
- No new runtime dependencies introduced.

## 19. Before-and-After Bundle Metrics
| Metric | `FINAL-QA-FIX-01` (`ed-a721aab9`) | `FINAL-QA-FIX-02` (`ed-00a0d7dd`) | Delta |
| --- | ---: | ---: | ---: |
| Initial JS raw (`dist/app/index.html`) | `586,019` B (`572.3 KiB`) | `591,552` B (`577.7 KiB`) | `+5,533` B (`+5.4 KiB`) |
| Initial JS gzip | `177,264` B (`173.1 KiB`) | `178,876` B (`174.7 KiB`) | `+1,612` B (`+1.6 KiB`) |
| Initial CSS raw | `191,776` B (`187.3 KiB`) | `189,815` B (`185.4 KiB`) | `-1,961` B (`-1.9 KiB`) |
| Initial CSS gzip | `36,715` B (`35.9 KiB`) | `36,500` B (`35.6 KiB`) | `-215` B (`-0.3 KiB`) |
| `editor.main` | `editor.main-BwQFSt9f.js` (`4,181,293` B) | `editor.main-GaA67KjQ.js` (`4,181,293` B) | `0` B |
| Total emitted JS files | `281` (`25,955,799` B) | `281` (`25,979,290` B) | `+23,491` B |
| Total emitted CSS files | `3` (`375,375` B) | `3` (`373,414` B) | `-1,961` B |
| Offline manifest | `74` req / `1` opt / `0` missing | `74` req / `1` opt / `0` missing | unchanged |
| Service worker precache | `16` entries (`781.24 KiB`) | `16` entries (`784.72 KiB`) | `+3.48 KiB` |
| `monacoInPrecache` | `false` | `false` | unchanged |
| Lazy chunks (`inInitialHtml: false`) | 5/5 separate | 5/5 separate | unchanged |

## 20. Updated Feature Matrix
Full matrices: [FINAL-FEATURE-TEST-MATRIX-V3.md](FINAL-FEATURE-TEST-MATRIX-V3.md) and [FINAL-FEATURE-TEST-MATRIX-V3.json](FINAL-FEATURE-TEST-MATRIX-V3.json).
- **`F-CORE-21`:** `PARTIALLY WORKING` -> **`VERIFIED WORKING`** (`F-CORE-21a`, `F-CORE-21c`, `F-CORE-21d` all verified; `F-CORE-21b` `N/A OBSOLETE`).
- **`F-CORE-04`:** remains **`PARTIALLY WORKING`** (`GB-QA-015` upstream, `GB-QA-016` mitigated).
- All other original classifications unchanged.

## 21. Updated Verification Rate
- Original tracked features: **`48`**
- Implemented: **`46`**
- Verified working: **`42`**
- Partially working: **`1`** (`F-CORE-04`)
- Broken: **`0`**
- Blocked from verification: **`3`** (`F-CORE-13`, `F-CORE-14`, `F-CORE-20`)
- Not implemented: **`2`** (`F-P11B-01`, `F-P11B-02`)
- **Verification rate:** `42 / 46 × 100 = 91.30%` (**`91.3%`**)

## 22. Remaining Upstream and Environment Blockers
- **`GB-QA-015` (P1, upstream blocked):** vendored `dompurify@3.4.17` inside `monaco-editor@0.58.0` (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`). Owner review required; no risk acceptance inferred.
- **`GB-QA-016` (P2, mitigated):** HTML-only `autoSurround: 'never'` mitigation active; upstream Monaco defect remains.
- **CSP preview scope note (by design):** `vercel.json` CSP only allows `cdn.jsdelivr.net` / `esm.sh` / `webr.r-wasm.org` (`script-src`) and `fonts.googleapis.com` (`style-src`) inside `srcDoc` previews; other popular CDN origins stay blocked in live preview while persisting for HTML/ZIP export.
- **External/environment blockers unchanged:** live BYOK AI keys, live Supabase auth/cloud sync, live Redis share store, live GitHub remote PR writes, live WebContainer boot (`FLOW-WC-LIVE`), native WASM smoke, Firefox/WebKit proxy block, live production header probe.

## 23. Files Created and Modified
- **Created (source):**
  - `src/services/externalLibraryValidation.ts`
  - `src/constants/keyboardShortcuts.ts`
- **Modified (source):**
  - `src/components/ExternalLibraryManager.tsx`
  - `src/services/externalLibraryService.ts`
  - `src/components/KeyboardShortcutsHelp.tsx`
  - `src/hooks/useAppShortcuts.ts`
  - `src/components/vscode/VSCodeMode.tsx`
  - `src/App.tsx`
  - `src/services/projects/projectDatabase.ts`
  - `src/services/webcontainer/staticServerAdapter.ts`
  - `src/services/projectArchiveService.ts`
  - `src/utils/projectExport.ts`
  - `src/services/backup/backupTypes.ts`
  - `src/services/backup/backupExportService.ts`
  - `src/services/backup/backupRestoreService.ts`
- **Created (test & evidence):**
  - `scripts/final-qa-fix-02-verify.mjs`
  - `docs/qa/evidence/final-qa-fix-02/{ext-lib,shortcuts}-{390x844,1366x768}-{dark,light}.png` (8 PNGs, dark & light visually inspected)
- **Created (V3 QA deliverables):**
  - `docs/qa/FINAL-QA-FIX-02-REPORT.md`
  - `docs/qa/FINAL-QA-FIX-02-RESULTS.json`
  - `docs/qa/FINAL-FEATURE-TEST-MATRIX-V3.md`
  - `docs/qa/FINAL-FEATURE-TEST-MATRIX-V3.json`
  - `docs/qa/FINAL-QA-SUMMARY-V3.json`
  - `docs/qa/FINAL-RELEASE-READINESS-V3.md`
- **Appended:** `docs/qa/BUG-REGISTER.md`

## 24. Owner Decisions Required
1. **`GB-QA-015` (P1, upstream):** explicitly approve deferring until an upstream `monaco-editor` release vendors `dompurify >= 3.5.0`.
2. **External Library Preview CSP policy:** confirm whether to keep strict `vercel.json` CSP (allowing only `cdn.jsdelivr.net`/`esm.sh`/`webr.r-wasm.org` scripts and `fonts.googleapis.com` styles inside `srcDoc` previews) or explicitly approve adding vetted CDN origins (e.g., `cdnjs.cloudflare.com`, `unpkg.com`, `cdn.tailwindcss.com`, `code.jquery.com`) in a dedicated security review.
3. **External environment verification:** decide when to run live BYOK AI, Supabase, Redis, GitHub remote, WebContainer, and non-Chromium browser smoke checks.

## 25. Final Recommendation
`A. ALL ACTIONABLE LOCAL QA FINDINGS RESOLVED — OWNER REVIEW REQUIRED BEFORE PHASE 11B`

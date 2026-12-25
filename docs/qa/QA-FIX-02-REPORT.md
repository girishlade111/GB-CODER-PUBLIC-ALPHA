# QA-FIX-02 — Offline Readiness Integrity & Core Functional Defects Report

**Date:** 2026-12-25  
**Target Bugs:** `GB-QA-001` (P1 HIGH), `GB-QA-004` (P2 MEDIUM), `GB-QA-005` (P2 MEDIUM), `GB-QA-006` (P2 MEDIUM), `GB-QA-009` (P2 MEDIUM)  
**Scope Note:** No QA-FIX-03, Phase 11B, Phase 12, or unrelated bug fixes (`GB-QA-007`, `008`, `010`, `011`, `012`, `013`, `014`) were started. No commits, pushes, merges, or issue closures were executed by this remediation run (external workspace auto-commits moved `HEAD` from `2b28b823` to `52fd9ade` during execution).

---

## 1. Executive Summary
- **Overall Status:** **PARTIAL** (`4` bugs `FIXED AND VERIFIED`, `1` bug `PARTIALLY FIXED`)
  - `GB-QA-001` (P1 HIGH — False-positive Monaco offline readiness): **`FIXED AND VERIFIED`**
  - `GB-QA-004` (P2 MEDIUM — Unsafe shared preview script embedding + discovered CSP `eval()` block): **`FIXED AND VERIFIED`**
  - `GB-QA-005` (P2 MEDIUM — Incorrect shared preview fork route): **`FIXED AND VERIFIED`**
  - `GB-QA-006` (P2 MEDIUM — AI Operations history permanently empty): **`PARTIALLY FIXED`** (honest unavailable state shipped; no authoritative writer exists in the repository for legacy `HistoryItem[]` selection operations)
  - `GB-QA-009` (P2 MEDIUM — External export missing secret detection): **`FIXED AND VERIFIED`**
- **Additional Real Defects Caught & Fixed Within Scope:**
  - `GB-QA-001`: Offline browser testing caught missing lazy `NewProjectModal` (34 KB), lazy `ProjectTabBar`, `codicon.ttf?<hash>` query-string cache miss (fixed via `matchOptions: { ignoreSearch: true }` on `gbcoder-app-chunks-cache`), and 8 missing Monaco lightweight syntax-mode chunks (`html`, `htmlMode`, `css`, `cssMode`, `jsonMode`, `javascript`, `typescript`, `tsMode`, excluding 3.59 MB `typescript-compiler`).
  - `GB-QA-004`: Real `/preview/SEC12345` browser testing caught that `/(.*)` CSP in `vercel.json` lacks `'unsafe-eval'`, silently blocking `eval(userScript)` inside the inherited `srcdoc` iframe. Replaced `eval(userScript)` with DOM `<script>` element creation using `textContent` while keeping `serializeForInlineScript()`, `sandbox="allow-scripts"`, and no `allow-same-origin` or CSP weakening.
  - `GB-QA-001`: Removed circular fallback `import('monaco-editor')` / `import('../../features/fullstack/fullstackFeature')` from `offlineReadinessService.ts`, which broke esbuild Node tests on `codicon.ttf` and risked incomplete offline preparation when the manifest is missing.

---

## 2. Repository Baseline
- **Branch:** `main`
- **Starting Commit:** `2b28b823` (`docs: add QA bug register and fix report documentation`)
- **Latest Observed Commit:** `52fd9ade` (committed externally in workspace during session)
- **Existing Changes Preserved:** Historical audit reports (`FULL-FEATURE-QA-REPORT.md`, `FEATURE-TEST-MATRIX.md`, `FEATURE-TEST-MATRIX.json`, `REGRESSION-TEST-REPORT.md`, `FIX-PRIORITY-ROADMAP.md`), `QA-FIX-01-REPORT.md`, and prior evidence files preserved intact.
- **Final Working Tree:** Clean relative to `52fd9ade` prior to creating this report and updating `BUG-REGISTER.md`.

---

## 3. Before-Fix Reproduction Results
1. **`GB-QA-001`:** `offlineReadinessService.ts` previously warmed only `monaco-editor/esm/vs/editor/editor.api.js` and matched `/(?:editor\.main|monaco-react|editor\.api)[^/?]*\.js/i` with OR logic. Opening `/app/projects/<id>/ide` offline after prep rendered the 500 error boundary (audit evidence: `qa-p11a-false-ready-edit.png`, `qa-p11a-offline-ide-broken.png`). Even after first manifest pass, real offline browser testing reproduced 500 error boundaries caused by uncached `ProjectTabBar` and `codicon-CMYWzYni.ttf?9aab6318a6710999273bab9c78a9fd71` (`docs/qa/evidence/qa-fix-02-offline-ide-debug.png`), plus 6 `pageerror`s from uncached `html` / `htmlMode` syntax chunks.
2. **`GB-QA-004`:** `src/components/PreviewSharePage.tsx` previously interpolated `JSON.stringify(javascript)` directly into an inline `<script>` (`sanitizedJs`) and executed it with `eval(userScript)`. Real `/preview/SEC12345` test also confirmed `vercel.json` `/(.*)` CSP blocked `eval(userScript)` (`data.msg === undefined`).
3. **`GB-QA-005`:** `PreviewSharePage.tsx` linked `Open in Editor` to `https://code.ladestack.in/?fork=<id>` (marketing root) instead of `/app/?fork=<encoded-id>`, and `src/App.tsx` lacked a guard against duplicate StrictMode `?fork=` handling.
4. **`GB-QA-006`:** `src/App.tsx` passed hardcoded `selectionHistory={[]}` to `CodeHistoryPage`. Codebase search verified zero writers exist anywhere in `src/` for legacy `HistoryItem[]` selection operations (`ConversationStore` stores only `CodeAssistSession[]` chat sessions per project under `gbcoder_ai_sessions_<projectId>`).
5. **`GB-QA-009`:** `prepareExternalExport()`, `openInCodePen()`, and `openInJsFiddle()` in `src/services/shareLinkService.ts` did not call `detectPotentialSecrets()`, allowing secret-bearing HTML/CSS/JS payloads to be submitted to third-party endpoints.

---

## 4. GB-QA-001 — Offline Readiness Integrity
- **Root Cause:** Incomplete single-module warming, permissive OR readiness check, missing lazy IDE chunks (`NewProjectModal`, `ProjectTabBar`, lightweight Monaco language modes), and query-string mismatch for `codicon-*.ttf?<hash>`.
- **Implemented Changes:**
  - `vite.config.ts`: Added `offlineEditorManifestPlugin()` (`apply: 'build'`) emitting `dist/app/offline-editor-manifest.json` (`schemaVersion: 1`, FNV-1a `buildId`, `required` array covering `fullstackFeature`, `monaco-react`, `editor.main`, `editor.api` if split, `NewProjectModal`, `ProjectTabBar`, lightweight web syntax modes `html`/`htmlMode`/`css`/`cssMode`/`jsonMode`/`javascript`/`typescript`/`tsMode` explicitly excluding `typescript-compiler`, transitive static chunk imports, CSS, codicon/manrope fonts, and core workers `editor`/`html`/`css`/`json.worker`; `optional` array for 5.87 MB `ts.worker`).
  - `vite.config.ts`: Added `'offline-editor-manifest.json'` to Workbox `globPatterns` and `matchOptions: { ignoreSearch: true }` to `gbcoder-app-chunks-cache`.
  - `src/services/offline/offlineReadinessService.ts`: Exported `OfflineEditorManifest` and `loadOfflineEditorManifest()`; replaced OR regex with strict `checkEditorOfflineAssets()` (exact manifest pathname matching when manifest exists, or 5-way AND fallback); updated `prepareSelectedOfflineAssets('lazy-editor-chunks')` to require an active SW, fetch all `manifest.required` assets into `gbcoder-app-chunks-cache` respecting `AbortSignal`, fail honestly if the manifest is unavailable (no circular `monaco-editor`/`fullstackFeature` import), and re-read CacheStorage to verify 100% presence before reporting success.
- **Emitted Production Manifest:** `67` required assets (`buildId: ed-535f0b36`, `HAS_TS_COMPILER: false`).
- **Real Browser Evidence (Fresh Context, Zero Prior Online IDE Visit):**
  - Online `/app/` -> SW active & controlling -> Settings -> Offline Readiness -> selected `Editor lazy chunks (Monaco)` -> clicked `Prepare Selected` -> `Cached` verified (`docs/qa/evidence/qa-fix-02-p11a-ready-verified.png`).
  - Disconnected network -> reloaded `/app/` offline -> clicked `+ New Project` offline -> created project offline -> Monaco mounted with full color syntax highlighting and `0` page errors -> typed `<!-- OFFLINE_FIX_02_VERIFIED_MARKER -->` -> `Ctrl+S` -> reloaded while still offline -> exact saved marker verified in Monaco (`docs/qa/evidence/qa-fix-02-offline-ide-saved.png`).
  - Reconnected network cleanly.
- **Negative Tests (`scripts/phase11a-storage-offline-tests.mjs` `C2`):** Single `editor.api.js` stays `partial`; missing worker stays `partial`; all 5 required fallback assets become `ready`; stale manifest hash downgrades back to `partial`. `15/15 PASS`.
- **Note on Scope:** Only supported editor/IDE workflow is claimed ready; WebContainer boot, npm installs, GitHub sync, BYOK AI APIs, and `ts.worker` remain honestly labeled online/optional.
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 5. GB-QA-004 — Shared Preview Script Embedding & CSP Compatibility
- **Root Cause:** Direct `JSON.stringify(javascript)` embedded inside inline `<script>` without escaping `<`, `>`, U+2028, U+2029; additionally `eval(userScript)` was silently blocked by `vercel.json` `/(.*)` CSP (no `'unsafe-eval'`).
- **Implemented Changes (`src/components/PreviewSharePage.tsx`):**
  - Added `serializeForInlineScript()` escaping `<` -> `\u003c`, `>` -> `\u003e`, U+2028, U+2029.
  - Replaced `sanitizedJs` / `eval(userScript)` with `serializedUserScript` and DOM `<script>` creation via `scriptEl.textContent = userScript; document.body.appendChild(scriptEl);`.
  - Preserved `sandbox="allow-scripts"` with no `allow-same-origin`; made zero changes to `vercel.json` CSP.
- **Browser Verification (`scripts/qa-fix-02-verify.mjs`):** Loaded real `/preview/SEC12345` with mocked `/api/preview?id=SEC12345` containing `</script><script>window.__BROKEN=true</script>` and parent-storage probe. Verified `sandbox === "allow-scripts"`, `srcdoc` contains `\u003c/script\u003e` and no raw `</script>`, script executed without breaking out (`window.__BROKEN === false`), exact string preserved, and parent `localStorage` secret remained unreachable.
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 6. GB-QA-005 — Shared Preview Fork Route
- **Implemented Changes:**
  - `src/components/PreviewSharePage.tsx`: Changed `editorUrl` to `shortId ? \`/app/?fork=${encodeURIComponent(shortId)}\` : '/app/'` (no hardcoded production domain).
  - `src/App.tsx`: Added `handledForkIdRef` guard so React StrictMode double-effects do not run `?fork=` import twice.
- **Verification (Deterministic Local Mock, NOT Live Redis):**
  - Real `/preview/SEC12345` `Open in Editor` link verified `href === "/app/?fork=SEC12345"`.
  - Real `/app/?fork=TEST1234` with mocked `/api/preview?id=TEST1234` opened VS Code IDE with imported fixture cleanly.
  - Invalid `/app/?fork=BAD` displayed `"This preview has expired or doesn't exist."`.
  - Live remote Upstash Redis share infrastructure remains unavailable in this environment (not claimed as live-tested).
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 7. GB-QA-006 — AI Operations History
- **Authoritative History Source Audit:** No writer exists anywhere in `src/` for legacy `HistoryItem[]` selection operations (`Explain`/`Debug`/etc.). `ConversationStore` (`src/services/ai/conversationStore.ts`) stores only chat-style `CodeAssistSession[]` per project (`gbcoder_ai_sessions_<projectId>`), a different schema.
- **Implemented Changes (`src/components/history/CodeHistoryPage.tsx`):** Updated the empty `AI Operations` tab state (when no search/filter is active and `selectionHistory` is empty) to display an honest unavailable notice: `"AI selection history is unavailable"` explaining that legacy selection-based AI operation history is not connected and directing users to **GB Assist** inside the VS Code IDE for persisted conversation history. No fabricated data, no credential persistence, and existing Code History tabs/filters/downloads preserved.
- **Remaining Limitations:** Real functional AI Operations history list remains unimplemented pending product decision on whether to retire the tab or wire it to `ConversationStore`.
- **Final Bug Status:** **`PARTIALLY FIXED`**

---

## 8. GB-QA-009 — External Export Secret Detection
- **Implemented Changes (`src/services/shareLinkService.ts`):**
  - Added `assertNoSecretsForExternalExport()` reusing `detectPotentialSecrets()`.
  - Enforced check in `prepareExternalExport()` (returns `{ ok: false, message }` naming detected categories only, never raw secret values), `openInCodePen()`, and `openInJsFiddle()` before calling `postToNewTab()`.
- **Verification (`scripts/qa-fix-02-verify.mjs`):**
  - Safe project returned `ok: true` and submitted `<form>`.
  - Synthetic API key in `html`, `css`, or `javascript` each returned `ok: false` without echoing raw secret.
  - Direct calls to `openInCodePen()` and `openInJsFiddle()` threw before `document.createElement('form')` was ever invoked (`formCreated === false`).
- **Note:** External third-party sites (CodePen/JSFiddle) were mocked/intercepted; no synthetic secrets were transmitted externally.
- **Final Bug Status:** **`FIXED AND VERIFIED`**

---

## 9. Security Verification Matrix

| Test ID | Boundary / Method | Expected | Actual | Status | Evidence |
| --- | --- | --- | --- | :---: | --- |
| `S-02-01` | `prepareExternalExport` with safe project | Allowed (`ok: true`) | `ok: true` | PASS | `qa-fix-02-verify.mjs` |
| `S-02-02` | `prepareExternalExport` with synthetic key in HTML/CSS/JS | Blocked, no raw secret echoed | All 3 blocked, no raw secret | PASS | `qa-fix-02-verify.mjs` |
| `S-02-03` | `openInCodePen` / `openInJsFiddle` direct call w/ secret | Throws before `<form>` creation | Both threw, `formCreated === false` | PASS | `qa-fix-02-verify.mjs` |
| `S-02-04` | Real `/preview/SEC12345` `</script>` payload + parent storage probe | Escaped `\u003c/script\u003e`, `sandbox="allow-scripts"`, no breakout, no parent storage leak | Matched expected | PASS | `qa-fix-02-verify.mjs` |
| `S-02-05` | QA-FIX-01 DuckDB Parquet SQLi + cross-project ownership | Preserved intact | 6/6 real browser + 9/9 unit PASS | PASS | `qa-fix-01-duckdb-browser-verify.mjs` |

---

## 10. Automated & Cross-Feature Regression Results

| Command / Script | Exit | Result | Notes |
| --- | :---: | --- | --- |
| `node scripts/qa-fix-02-verify.mjs` | `0` | **PASS (6/6 checks)** | 3 unit + 3 real-browser (`GB-QA-001`, `004`, `005`) |
| `node scripts/phase11a-storage-offline-tests.mjs` | `0` | **PASS (15/15)** | Includes updated strict `C2` negative tests |
| `node scripts/code-history-tests.mjs` | `0` | **PASS (11/11)** | |
| `node scripts/phase02-offline-safety-tests.mjs` | `0` | **PASS (10/10)** | |
| `node scripts/phase03-checkpoint-tests.mjs` | `0` | **PASS (8/8)** | |
| `node scripts/workspace-reliability-tests.mjs` | `0` | **PASS (25/25)** | |
| `node scripts/editor-persistence-tests.mjs` | `0` | **PASS (40/40)** | |
| `node scripts/phase09-database-tests.mjs` | `0` | **PASS (9/9)** | QA-FIX-01 intact |
| `node scripts/mr11-database-tests.mjs` | `0` | **PASS (9/9)** | |
| `node scripts/phase07-multi-project-tests.mjs` | `0` | **PASS (17/17)** | |
| `node scripts/phase07c-advanced-tests.mjs` | `0` | **PASS (5/5)** | |
| `node scripts/backup-restore-tests.mjs` | `0` | **PASS (40/40)** | |
| `node scripts/audit-routes.mjs` | `0` | **PASS (11/11)** | |
| `node scripts/audit-headers.mjs` | `0` | **PASS (14/14)** | |
| `node scripts/e2e-code-history.mjs` | `0` | **PASS (6/6)** | Real browser |
| `node scripts/e2e-phase02-offline.mjs` | `0` | **PASS (6/6)** | Real browser |
| `node scripts/e2e-phase03-checkpoints.mjs` | `0` | **PASS (5/5)** | Real browser |
| `node scripts/qa-fix-01-duckdb-browser-verify.mjs` | `0` | **PASS (6/6)** | Real DuckDB + IDB browser |
| `node scripts/e2e-phase11a-storage-offline.mjs` | `1` | **FAIL (6/7, pre-existing flake)** | Timed out on `time-machine-modal` at line 358 (tracked under `GB-QA-014`); PASS 1–6 green |

---

## 11. Build & Static Quality Gates (Final Source)

| Command | Exit | Result |
| --- | :---: | --- |
| `npm run typecheck` | `0` | PASS (0 errors) |
| `npm run lint` | `0` | PASS (`0 errors, 132 warnings` — exact baseline, 0 new warnings) |
| `npx eslint src/components/PreviewSharePage.tsx` | `0` | PASS (0 errors, 0 warnings) |
| `npm run verify:deploy` | `0` | PASS (all checks; `--live-url` skipped locally) |
| `NODE_ENV=production npm run build` | `0` | PASS (`130,161 ms`) |
| `npm run verify:bundle` | `0` | PASS (`565.6 kB` JS / `170.8 kB` gzip; `185.5 kB` CSS; baseline was `565.5 kB` JS / `170.8 kB` gzip / `185.5 kB` CSS) |
| `npm run audit:build-output` | `0` | PASS (`15/15`) |
| `git diff --check` | `0` | PASS |

---

## 12. Files Changed in QA-FIX-02 (`2b28b823..HEAD` + Docs)
- `vite.config.ts`
- `src/services/offline/offlineReadinessService.ts`
- `src/components/PreviewSharePage.tsx`
- `src/App.tsx`
- `src/components/history/CodeHistoryPage.tsx`
- `src/services/shareLinkService.ts`
- `scripts/phase11a-storage-offline-tests.mjs`
- `scripts/qa-fix-02-verify.mjs`
- `docs/qa/evidence/qa-fix-02-p11a-ready-verified.png`
- `docs/qa/evidence/qa-fix-02-offline-ide-debug.png`
- `docs/qa/evidence/qa-fix-02-offline-ide-saved.png`
- `docs/qa/QA-FIX-02-REPORT.md` (this file)
- `docs/qa/BUG-REGISTER.md` (appended QA-FIX-02 remediation section)

---

## 13. Updated Bug Register Summary
- **Fixed & Verified (6 total across QA-FIX-01 + QA-FIX-02):** `GB-QA-001`, `GB-QA-002`, `GB-QA-003`, `GB-QA-004`, `GB-QA-005`, `GB-QA-009`
- **Partially Fixed (1):** `GB-QA-006` (honest unavailable state shipped; no legacy selection-history writer exists)
- **Remaining Open P1 Bugs:** **0**
- **Remaining Open P2 Bugs (2):** `GB-QA-007` (Monaco cancellation reliability), `GB-QA-008` (COEP test infrastructure false-pass)
- **Remaining Open P3 Bugs (5):** `GB-QA-010`, `GB-QA-011`, `GB-QA-012`, `GB-QA-013`, `GB-QA-014`
- **Newly Discovered Unfixed Defects:** None outside the two defects caught and fixed inside `GB-QA-001` (`ProjectTabBar` + `codicon.ttf?<hash>` + syntax modes) and `GB-QA-004` (`eval()` blocked by `/(.*)` CSP).

---

## 14. Remaining Limitations
- Live Upstash Redis `/api/preview` sharing, Supabase, GitHub OAuth, and paid AI provider APIs were not tested live (mocked deterministically).
- `scripts/e2e-phase11a-storage-offline.mjs` step 7 (`time-machine-modal`) remains flaky (`GB-QA-014`).
- `GB-QA-006` has no backend/writer for legacy selection-based AI operation history; decide in a future product task whether to connect `ConversationStore` or remove the tab.
- Cold offline startup on an unvisited browser profile remains honestly unsupported.

---

## 15. Final Recommendation
**`READY FOR QA-FIX-03`**

All P1 HIGH bugs (`GB-QA-001`, `GB-QA-002`, `GB-QA-003`) and security/routing/export P2 bugs (`GB-QA-004`, `GB-QA-005`, `GB-QA-009`) are `FIXED AND VERIFIED` with real-browser evidence, zero build/lint/typecheck regressions, and critical-path JS delta of `+0.1 kB` (`0.0 kB` gzip). `GB-QA-006` is honestly surfaced as unavailable pending a product design decision rather than showing misleading empty UI.

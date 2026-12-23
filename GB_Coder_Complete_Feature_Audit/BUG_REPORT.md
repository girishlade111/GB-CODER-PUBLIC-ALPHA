# GB Coder Audit — Confirmed Bug & Issue Report

Severity Summary: **P0 Critical: 0** | **P1 High: 3** (0 open) | **P2 Medium: 7** (0 open) | **P3 Low: 9** (9 open) | **Total: 19** (9 open)

## BUG-001 [P1] — Inline AI completion endpoint hardcodes retired gemini-1.5-flash model

- **Category:** AI / Copilot
- **Affected Feature:** api/ai/inline-completion.js
- **Status:** Resolved & Verified (2026-12-22)
- **Environment:** Serverless API
- **Files:** `api/ai/inline-completion.js:58`
- **Steps to Reproduce:** Call POST /api/ai/inline-completion with a valid BYOK Gemini API key; upstream receives retired model ID.
- **Root Cause:** Verified: line 58 sets const MODEL = "gemini-1.5-flash", which Gemini API retired (acknowledged in api/vision-to-code.js:43).
- **Recommended Fix:** Update MODEL to a live Gemini Flash model (e.g., gemini-3-flash-preview or env-configurable default) matching api/vision-to-code.js.
- **Complexity:** Small | **Roadmap Phase:** Phase B

## BUG-002 [P1] — Gemini provider testConnection() and model catalog reference retired gemini-1.5-flash/pro

- **Category:** AI / BYOK
- **Affected Feature:** GeminiProvider
- **Status:** Resolved & Verified (2026-12-22)
- **Environment:** Browser client
- **Files:** `src/services/ai/providers/geminiProvider.ts`, `src/services/ai/providerCatalog.ts`
- **Steps to Reproduce:** Enter a valid Gemini key in BYOK settings and click Test Connection.
- **Root Cause:** Verified: src/services/ai/providers/geminiProvider.ts:277 calls getGenerativeModel({ model: "gemini-1.5-flash" }); providerCatalog.ts:101,111 and geminiProvider.ts:41,50 list retired models.
- **Recommended Fix:** Replace retired model IDs with live Gemini API models and keep testConnection() aligned with provider default.
- **Complexity:** Small | **Roadmap Phase:** Phase B

## BUG-003 [P1] — 4 HIGH transitive dependency advisories in root, root-prod, and apps/marketing

- **Category:** Security / Dependencies
- **Affected Feature:** astro -> svgo -> css-select -> domutils <= 4.0.2
- **Status:** Resolved & Verified (2026-12-22)
- **Environment:** npm audit (2026-12-22)
- **Files:** `package.json`, `package-lock.json`, `apps/marketing/package.json`, `apps/marketing/package-lock.json`, `src/services/backup/backupCrypto.ts`
- **Steps to Reproduce:** Run npm audit in repo root and apps/marketing.
- **Root Cause:** Verified: domutils <= 4.0.2 carries 2 high (GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr) and 4 moderate DoS advisories. Build-time marketing dependency only; zero browser-bundle exposure. Do NOT run npm audit fix --force (downgrades astro to 5.15.9).
- **Recommended Fix:** Track upstream astro/svgo/css-select releases that upgrade domutils > 4.0.2 and apply targeted lockfile overrides only after regression test.
- **Complexity:** Medium | **Roadmap Phase:** Phase A

## BUG-004 [P2] — Marketing site advertises QR Mobile Preview while /app/ retired it

- **Category:** Marketing vs Implementation
- **Affected Feature:** Mobile Preview QR (/mpreview/:id)
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Production & Local
- **Files:** `apps/marketing/src/i18n/features.ts`, `apps/marketing/src/i18n/home.ts`
- **Resolution:** Kept legacy `/mpreview/:id` retired in `src/App.tsx`; removed misleading QR mobile preview claims across all 9 locales in `features.ts` and `home.ts`, aligning with sandboxed iframe preview, detached popout window, read-only share links, and viewport presets. Verified by `verify-phase2-fixes.mjs` and Playwright `/features` check.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-005 [P2] — False-positive Session Recovered modal after IndexedDB save; Escape does not dismiss

- **Category:** Storage / UX
- **Affected Feature:** SessionRecoveryModal
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Chromium (local preview)
- **Files:** `src/App.tsx`, `src/hooks/useAutoSave.ts`, `src/components/SessionRecoveryModal.tsx`
- **Resolution:** Cleared `snapshotService.clearAutoSave()` after confirmed IndexedDB flush and `onRestore`; added `shouldSave` guard in `useAutoSave.ts`; added dialog semantics, close button, and Escape key dismissal preserving unsaved data. Verified live in Chromium (`AUTOSAVE_PRESENT_AFTER_IDLE=false`, zero false positives on reload, Escape dismisses while keeping autosave slot).
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-006 [P2] — DuckDB-WASM (and all WASM runtimes) lack local fallback when jsDelivr times out

- **Category:** Runtime Reliability / Offline
- **Affected Feature:** DuckDB-WASM 1.32.0 & CDN-loaded runtimes
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Chromium (mr11-browser-db-smoke.mjs)
- **Files:** `src/services/database/manifest.ts`, `src/services/database/contracts.ts`, `src/services/database/assetLoader.ts`, `src/services/database/adapters/duckdbAdapter.ts`, `vite.config.ts`
- **Resolution:** Added pinned secondary mirrors (`esm.sh` ESM, `unpkg.com` WASM/worker), `DB_ASSET_FETCH_FAILED`, and shared `assetLoader.ts` with `gb-coder-runtime-assets-v1` CacheStorage persistence, SHA-256 + byte-length verification, retry-with-backoff, and `esm.sh` SW caching. Verified via `verify-phase2-fixes.mjs`, `mr11-database-tests.mjs` (9/9), and live Chromium `mr11-browser-db-smoke.mjs --engine=duckdb` (`PASS: duckdb`).
- **Complexity:** Medium | **Roadmap Phase:** Phase C

## BUG-007 [P2] — Missing CSP and X-Content-Type-Options headers on marketing root / and /api/*

- **Category:** Security Headers
- **Affected Feature:** https://code.ladestack.in/ and /api/*
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Live Production & Local Preview
- **Files:** `vercel.json`, `scripts/preview-combined.mjs`, `scripts/audit-headers.mjs`
- **Resolution:** Added baseline `/(.*)` headers (nosniff, Referrer-Policy, Permissions-Policy, CSP without `unsafe-eval`/COEP) and strict `/api/(.*)` headers (`default-src 'none'` + inline styles/data images for status pages) in `vercel.json` and `scripts/preview-combined.mjs`. Preserved COOP/COEP/WASM/worker CSP on `/app*`, `/ide*`, `/github*`, and added IDE CSP to `/preview-popout`. Verified via `audit-headers.mjs` (10/10), `verify-deploy-config.mjs`, and live Playwright checks (0 CSP violations).
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-008 [P2] — chunkRecovery offline probe runs before recovery guards and reports wrong error code

- **Category:** PWA / Chunk Recovery
- **Affected Feature:** src/utils/chunkRecovery.ts
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Node unit test & runtime
- **Files:** `src/utils/chunkRecovery.ts`, `src/App.tsx`, `scripts/verify-import-chunk-recovery.mjs`
- **Resolution:** Reordered `purgeAndReload()` to run recovery guards before `isOriginReachable()`, separated `CHUNK_LOAD_OFFLINE` from `CHUNK_LOAD_BLOCKED_UNSAVED`, prevented unhandled recovery errors, registered `flushProjectSave()` guard in `src/App.tsx`, and verified runtime/CDN cache preservation. `verify-import-chunk-recovery.mjs` passed 15/15 (including 05c and 05d).
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-009 [P2] — 2 unlabeled <input> elements inside unified IDE DOM

- **Category:** Accessibility
- **Affected Feature:** IDE Explorer / Workbench inputs
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Chromium (1440x900)
- **Files:** `src/components/vscode/VSCodeMode.tsx`, `src/components/vscode/FileTreeView.tsx`, `src/components/workbench/WorkbenchSettingsModal.tsx`
- **Resolution:** Added `aria-label` to hidden `explorer-file-input` and `explorer-folder-input` in `VSCodeMode.tsx`, `aria-label` to rename/draft inputs in `FileTreeView.tsx`, and `htmlFor`/`id` bindings in `WorkbenchSettingsModal.tsx`. Verified live in Chromium at 1440x900 after rebuild: `UNLABELED_COUNT=0 / TOTAL=2`.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-010 [P2] — Documentation and marketing claims drift (Vite v5.4, zero telemetry, ZIP permissions, debugger docs)

- **Category:** Docs / Marketing Accuracy
- **Affected Feature:** README.md, marketing, docs/RUNTIME_GUIDE.md
- **Status:** Resolved & Verified (2026-12-23, Phase 2)
- **Environment:** Repo inspection
- **Files:** `README.md`, `apps/marketing/src/i18n/features.ts`, `apps/marketing/src/i18n/home.ts`, `docs/RUNTIME_GUIDE.md`
- **Resolution:** Updated `README.md` to Vite 7.3 / TypeScript 5.9 (installed 7.3.8 / 5.9.3), reconciled consent-gated analytics and browser ZIP export limitations across all 9 locales in `features.ts` (plus QR removal in `features.ts` and `home.ts`), and updated `docs/RUNTIME_GUIDE.md` for `jsDebugAdapter.ts`. Verified via `verify-phase2-fixes.mjs` (10/10) and full unified build.
- **Complexity:** Small | **Roadmap Phase:** Phase D

## BUG-011 [P3] — verify-deploy-config.mjs --verify-release checks pre-marketing / layout

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/verify-deploy-config.mjs
- **Status:** Confirmed
- **Environment:** Repo script
- **Files:** `scripts/verify-deploy-config.mjs:331`
- **Steps to Reproduce:** Inspect or run node scripts/verify-deploy-config.mjs --verify-release.
- **Root Cause:** Verified: lines 331, 355, 382 check /, /assets/index-*.js, and root /sw.js instead of /app/.
- **Recommended Fix:** Update --verify-release paths to /app/, /app/assets/index-*.js, and /app/sw.js.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-012 [P3] — webcontainer-lifecycle-hardening-tests.mjs T10 fails on renamed help banner

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/webcontainer-lifecycle-hardening-tests.mjs
- **Status:** Confirmed
- **Environment:** Node test
- **Files:** `scripts/webcontainer-lifecycle-hardening-tests.mjs:294`
- **Steps to Reproduce:** Run node scripts/webcontainer-lifecycle-hardening-tests.mjs.
- **Root Cause:** Verified: expects "Cheat Sheet" or "GB Coder Terminal", while src/services/localShell.ts:134 prints "GB Coder Workspace Operations (No Runtime Booted)".
- **Recommended Fix:** Update T10 assertion to match intentional Workspace Operations help heading.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-013 [P3] — fx06-tests.mjs passes 4/4 tests then hangs past 60s timeout

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/fx06-tests.mjs
- **Status:** Confirmed
- **Environment:** Node test
- **Files:** `scripts/fx06-tests.mjs`
- **Steps to Reproduce:** Run node scripts/fx06-tests.mjs.
- **Root Cause:** Verified: printed "FX-06 Unit/Live Summary: 4 passed, 0 failed" then stayed alive (likely HTTP keep-alive socket/handle).
- **Recommended Fix:** Close open handles or explicitly exit after summary.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-014 [P3] — e2e-phase08-webcontainer-smoke.mjs assumes auto-boot (violates lazy-boot policy)

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/e2e-phase08-webcontainer-smoke.mjs
- **Status:** Confirmed
- **Environment:** Chromium E2E
- **Files:** `scripts/e2e-phase08-webcontainer-smoke.mjs:245`
- **Steps to Reproduce:** Run node scripts/e2e-phase08-webcontainer-smoke.mjs.
- **Root Cause:** Verified: historical issue #2 still present — __GBCODER_WEBCONTAINER_INSTANCE__ is undefined because zero-unauthorized-boot keeps runtime idle until explicit click.
- **Recommended Fix:** Update script to click Start WebContainer / authorize runtime trust before inspecting WebContainer instance.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-015 [P3] — e2e-workspace-app.mjs times out on removed [data-testid="nav-home"] selector

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/e2e-workspace-app.mjs
- **Status:** Confirmed
- **Environment:** Chromium E2E
- **Files:** `scripts/e2e-workspace-app.mjs`
- **Steps to Reproduce:** Run node scripts/e2e-workspace-app.mjs.
- **Root Cause:** Verified: S1 & S2a wait for removed [data-testid="nav-home"]; S6 checks [data-testid="vscode-file-tree"] without opening Explorer.
- **Recommended Fix:** Update selectors to match current unified workbench DOM and explicitly switch to Explorer before S6.
- **Complexity:** Medium | **Roadmap Phase:** Phase E

## BUG-016 [P3] — e2e-phase2-workbench.mjs dirty-dot assertion races with 1200ms autosave

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/e2e-phase2-workbench.mjs
- **Status:** Confirmed
- **Environment:** Chromium E2E
- **Files:** `scripts/e2e-phase2-workbench.mjs:384-395`
- **Steps to Reproduce:** Run node scripts/e2e-phase2-workbench.mjs.
- **Root Cause:** Verified: scenarios 19-21 toggle 4 panels with waits + screenshot (~1.5s), exceeding PROJECT_SAVE_DEBOUNCE_MS (1200ms) so autosave clears the dirty dot before assertion.
- **Recommended Fix:** Assert editor text buffer survival and either disable autosave or complete toggles inside debounce window.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-017 [P3] — Local dist/ directory stale (commit 328a1ec5) vs HEAD & prod (b81ca588)

- **Category:** Build / Environment
- **Affected Feature:** dist/build-manifest.json
- **Status:** Confirmed
- **Environment:** Local workspace
- **Files:** `dist/build-manifest.json`
- **Steps to Reproduce:** Compare dist/build-manifest.json against https://code.ladestack.in/build-manifest.json.
- **Root Cause:** Verified: dist/build-manifest.json shows 328a1ec5 built 2026-12-23T05:14Z; prod shows b81ca588 built 05:35Z.
- **Recommended Fix:** Rebuild locally with npm run build when validating local dist parity.
- **Complexity:** Small | **Roadmap Phase:** Phase D

## BUG-018 [P3] — Cramped code editing column on 390x844 mobile viewport

- **Category:** Responsive Design
- **Affected Feature:** VSCodeMode mobile layout
- **Status:** Confirmed
- **Environment:** Chromium 390x844
- **Files:** `src/components/workbench/WorkbenchShell.tsx`
- **Steps to Reproduce:** Open IDE project at 390x844 viewport.
- **Root Cause:** Verified visually in ide-390x844.png: zero horizontal overflow, but fixed activity bar leaves narrow editing surface.
- **Recommended Fix:** Consider collapsible bottom/drawer activity bar on viewports < 640px.
- **Complexity:** Medium | **Roadmap Phase:** Phase D

## BUG-019 [P3] — ESLint emits 144 warnings (0 errors)

- **Category:** Code Quality
- **Affected Feature:** src/ and apps/marketing/
- **Status:** Confirmed
- **Environment:** npm run lint
- **Files:** `src/components/CodeEditor.tsx`, `src/services/webcontainer/webcontainerService.ts`
- **Steps to Reproduce:** Run npm run lint.
- **Root Cause:** Verified: mostly @typescript-eslint/no-explicit-any and react-refresh/only-export-components.
- **Recommended Fix:** Gradually replace explicit any types and split non-component exports.
- **Complexity:** Medium | **Roadmap Phase:** Phase E

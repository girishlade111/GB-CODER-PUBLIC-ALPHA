# GB Coder Audit — Bug & Issue Tracking Report

Severity Summary: **P0 Critical: 0** | **P1 High: 3 (0 open)** | **P2 Medium: 7 (0 open)** | **P3 Low: 9 (1 partially resolved debt)** | **Total: 19 (18 resolved, 1 partially resolved)**

## BUG-001 [P1] — Inline AI completion endpoint hardcodes retired gemini-1.5-flash model

- **Category:** AI / Copilot
- **Affected Feature:** api/ai/inline-completion.js
- **Status:** Resolved & Verified
- **Environment:** Serverless API
- **Files:** `api/ai/inline-completion.js`, `src/services/inlineCopilotService.ts`
- **Verification / Repro:** Mock/unit/security passed; live paid inference not executed.
- **Details / Root Cause:** Updated to env-configurable gemini-3-flash-preview default + retired 1.5-* guard + client model forwarding.
- **Resolution:** Completed in Phase 1.
- **Complexity:** Small | **Roadmap Phase:** Phase B

## BUG-002 [P1] — Gemini provider testConnection() and model catalog reference retired gemini-1.5-flash/pro

- **Category:** AI / BYOK
- **Affected Feature:** GeminiProvider
- **Status:** Resolved & Verified
- **Environment:** Browser client
- **Files:** `src/services/ai/providers/geminiProvider.ts`, `src/services/ai/providerCatalog.ts`
- **Verification / Repro:** Unit/mock/security passed; live paid inference not executed.
- **Details / Root Cause:** Updated to gemini-3-flash-preview / gemini-3.1-pro-preview; retired 1.5-* removed/guarded.
- **Resolution:** Completed in Phase 1.
- **Complexity:** Small | **Roadmap Phase:** Phase B

## BUG-003 [P1] — 4 HIGH transitive dependency advisories in root, root-prod, and apps/marketing

- **Category:** Security / Dependencies
- **Affected Feature:** astro -> svgo -> css-select -> domutils <= 4.0.2
- **Status:** Resolved & Verified
- **Environment:** npm audit (2026-12-23)
- **Files:** `package.json`, `package-lock.json`, `apps/marketing/package.json`, `apps/marketing/package-lock.json`
- **Verification / Repro:** npm audit reports 0 vulns in root, root-prod, marketing, standalone, server.
- **Details / Root Cause:** Scoped astro.svgo overrides applied; clean npm ci verified (root 828 pkgs, marketing 213 pkgs); 0 vulnerabilities across all 5 workspaces.
- **Resolution:** Completed in Phase 1.
- **Complexity:** Medium | **Roadmap Phase:** Phase A

## BUG-004 [P2] — Marketing site advertises QR Mobile Preview while /app/ retired it

- **Category:** Marketing vs Implementation
- **Affected Feature:** Mobile Preview QR (/mpreview/:id)
- **Status:** Resolved & Verified
- **Environment:** Local Dist
- **Files:** `apps/marketing/src/i18n/features.ts`, `apps/marketing/src/i18n/home.ts`
- **Verification / Repro:** Verified in REG-MARKETING and REG-LAZYBOOT.
- **Details / Root Cause:** /mpreview/:id shows retired notice; QR preview claims removed across all 9 locales in features.ts and home.ts.
- **Resolution:** Completed in Phase 2.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-005 [P2] — False-positive Session Recovered modal after IndexedDB save; Escape does not dismiss

- **Category:** Storage / UX
- **Affected Feature:** SessionRecoveryModal
- **Status:** Resolved & Verified
- **Environment:** Chromium (local dist)
- **Files:** `src/App.tsx`, `src/hooks/useAutoSave.ts`, `src/components/SessionRecoveryModal.tsx`
- **Verification / Repro:** Verified in REG-AUTOSAVE-OVERLAP (modalCountAfterReload: 0) and REG-SESSION-MODAL.
- **Details / Root Cause:** Autosave slot cleared on IDB flush; Escape key + dialog semantics preserve unsaved recovery data.
- **Resolution:** Completed in Phase 2.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-006 [P2] — DuckDB-WASM (and all WASM runtimes) lack local fallback when jsDelivr times out

- **Category:** Runtime Reliability / Offline
- **Affected Feature:** DuckDB-WASM 1.32.0 & CDN-loaded runtimes
- **Status:** Resolved & Verified
- **Environment:** Chromium (mr11-browser-db-smoke.mjs)
- **Files:** `src/services/database/manifest.ts`, `src/services/database/assetLoader.ts`, `src/services/database/adapters/duckdbAdapter.ts`
- **Verification / Repro:** verify-phase2-fixes 10/10 PASS; duckdb live Chromium PASS in 30.8s.
- **Details / Root Cause:** Added pinned mirrors (esm.sh, unpkg.com), shared assetLoader.ts with SHA-256 + CacheStorage, retry backoff.
- **Resolution:** Completed in Phase 2.
- **Complexity:** Medium | **Roadmap Phase:** Phase C

## BUG-007 [P2] — Missing CSP and X-Content-Type-Options headers on marketing root / and /api/*

- **Category:** Security Headers
- **Affected Feature:** vercel.json & scripts/preview-combined.mjs
- **Status:** Resolved & Verified
- **Environment:** Local Preview (Prod deploy pending)
- **Files:** `vercel.json`, `scripts/preview-combined.mjs`
- **Verification / Repro:** audit-headers 10/10 PASS; REG-HEADERS PASS; verify-deploy-config --verify-release local PASS.
- **Details / Root Cause:** Added baseline /(.*) and strict /api/(.*) CSP + nosniff + Referrer-Policy without forcing COEP on marketing assets.
- **Resolution:** Completed in Phase 2 (deploy pending authorization).
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-008 [P2] — chunkRecovery offline probe runs before recovery guards and reports wrong error code

- **Category:** PWA / Chunk Recovery
- **Affected Feature:** src/utils/chunkRecovery.ts
- **Status:** Resolved & Verified
- **Environment:** Node unit & E2E
- **Files:** `src/utils/chunkRecovery.ts`, `src/App.tsx`
- **Verification / Repro:** verify-import-chunk-recovery.mjs 15/15 PASS; e2e-stale-chunk-recovery.mjs PASS.
- **Details / Root Cause:** Recovery guards run before offline probe; CHUNK_LOAD_OFFLINE separated from CHUNK_LOAD_BLOCKED_UNSAVED; runtime/CDN caches preserved.
- **Resolution:** Completed in Phase 2.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-009 [P2] — 2 unlabeled <input> elements inside unified IDE DOM

- **Category:** Accessibility
- **Affected Feature:** IDE Explorer / Workbench inputs
- **Status:** Resolved & Verified
- **Environment:** Chromium (1440x900)
- **Files:** `src/components/vscode/VSCodeMode.tsx`, `src/components/vscode/FileTreeView.tsx`, `src/components/workbench/WorkbenchSettingsModal.tsx`
- **Verification / Repro:** A11Y-01 PASS (3/3 inputs labeled, 56/56 buttons labeled, 0 native selects); REG-A11Y-RESP PASS (5/5 inputs labeled).
- **Details / Root Cause:** Added aria-label and htmlFor/id bindings to VSCodeMode, FileTreeView, and WorkbenchSettingsModal inputs.
- **Resolution:** Completed in Phase 2.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-010 [P2] — Documentation and marketing claims drift (Vite v5.4, zero telemetry, ZIP permissions, debugger docs)

- **Category:** Docs / Marketing Accuracy
- **Affected Feature:** README.md, marketing, docs/RUNTIME_GUIDE.md
- **Status:** Resolved & Verified
- **Environment:** Repo inspection
- **Files:** `README.md`, `apps/marketing/src/i18n/features.ts`, `docs/RUNTIME_GUIDE.md`
- **Verification / Repro:** verify-phase2-fixes.mjs 10/10 PASS.
- **Details / Root Cause:** Updated README to Vite 7.3, reconciled analytics & ZIP claims across 9 locales, updated RUNTIME_GUIDE.md for jsDebugAdapter.ts.
- **Resolution:** Completed in Phase 2.
- **Complexity:** Small | **Roadmap Phase:** Phase D

## BUG-011 [P3] — verify-deploy-config.mjs --verify-release checks pre-marketing / layout

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/verify-deploy-config.mjs
- **Status:** Resolved & Verified
- **Environment:** Local Preview
- **Files:** `scripts/verify-deploy-config.mjs`
- **Verification / Repro:** PASS exit 0 against http://127.0.0.1:4231.
- **Details / Root Cause:** Updated --verify-release to /app/, /ide, /github/owner/repo, /app/assets/index-*.js, /app/sw.js, and / baseline CSP/nosniff.
- **Resolution:** Completed in Phase 3.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-012 [P3] — webcontainer-lifecycle-hardening-tests.mjs T10 fails on renamed help banner

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/webcontainer-lifecycle-hardening-tests.mjs
- **Status:** Resolved & Verified
- **Environment:** Node test
- **Files:** `scripts/webcontainer-lifecycle-hardening-tests.mjs`
- **Verification / Repro:** PASS exit 0 in 76/76 unit run.
- **Details / Root Cause:** Updated T10 assertion to intentional Workspace Operations banner.
- **Resolution:** Completed in Phase 3.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-013 [P3] — fx06-tests.mjs passes 4/4 tests then hangs past 60s timeout

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/fx06-tests.mjs
- **Status:** Resolved & Verified
- **Environment:** Node test
- **Files:** `scripts/fx06-tests.mjs`
- **Verification / Repro:** PASS exit 0 in 5054ms.
- **Details / Root Cause:** Added esbuild.stop() and explicit process.exit after cleanup.
- **Resolution:** Completed in Phase 3.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-014 [P3] — e2e-phase08-webcontainer-smoke.mjs assumes auto-boot (violates lazy-boot policy)

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/e2e-phase08-webcontainer-smoke.mjs
- **Status:** Resolved & Verified
- **Environment:** Chromium E2E
- **Files:** `scripts/e2e-phase08-webcontainer-smoke.mjs`
- **Verification / Repro:** SMOKE 1, 2a, 2b HMR, 3 ALL PASS (exit 0).
- **Details / Root Cause:** Updated for lazy-boot idle check + explicit Start WebContainer activation.
- **Resolution:** Completed in Phase 3.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-015 [P3] — e2e-workspace-app.mjs times out on removed [data-testid="nav-home"] selector

- **Category:** Test Infrastructure
- **Affected Feature:** scripts/e2e-workspace-app.mjs
- **Status:** Resolved & Verified
- **Environment:** Chromium E2E
- **Files:** `src/components/workbench/WorkbenchTitleBar.tsx`, `scripts/e2e-workspace-app.mjs`
- **Verification / Repro:** Exact WS_SCENARIO=S10,S11 PASS; S6b,S6c,S6d PASS; S1,S2a,S4,S5,S6,S7,S8 PASS.
- **Details / Root Cause:** Restored nav-home data-testid, added ensureExplorerOpen(), exact WS_SCENARIO matching, and deterministic S10 one-shot IDB trap + popstate overlap. 13/13 current-policy scenarios PASS; S2b/S3/S8b/S9 noted outdated.
- **Resolution:** Completed in Phase 3 + final regression audit.
- **Complexity:** Medium | **Roadmap Phase:** Phase E

## BUG-016 [P3] — e2e-phase2-workbench.mjs dirty-dot assertion & failed-flush data-loss race

- **Category:** Test Infrastructure / Storage Race
- **Affected Feature:** scripts/e2e-phase2-workbench.mjs & src/App.tsx
- **Status:** Resolved & Verified
- **Environment:** Chromium E2E
- **Files:** `src/App.tsx`, `scripts/e2e-phase2-workbench.mjs`
- **Verification / Repro:** e2e-phase2-workbench.mjs 37/37 PASS; REG-AUTOSAVE-OVERLAP injected_fail -> put_ok -> reload PASS.
- **Details / Root Cause:** Guarded pendingProjectSaveRef on failed flush in src/App.tsx; fixed e2e-phase2-workbench.mjs tree-file selector, active-tab check, and dirtyDot.count() strict-mode bug.
- **Resolution:** Completed in Phase 3 + final regression audit.
- **Complexity:** Small | **Roadmap Phase:** Phase E

## BUG-017 [P3] — Local dist/ directory stale (commit 328a1ec5) vs HEAD

- **Category:** Build / Environment
- **Affected Feature:** dist/build-manifest.json
- **Status:** Resolved & Verified
- **Environment:** Local workspace
- **Files:** `dist/build-manifest.json`
- **Verification / Repro:** npm run build exit 0; verify:bundle exit 0 (520.3 kB raw / 157.7 kB gzip).
- **Details / Root Cause:** Rebuilt unified dist/ (65,871,980 bytes, 0 failures) at commit 88b3a5e9 (zero src/api/apps diffs to HEAD).
- **Resolution:** Completed in Phase 3 & final regression audit.
- **Complexity:** Small | **Roadmap Phase:** Phase D

## BUG-018 [P3] — Cramped code editing column on 390x844 mobile viewport

- **Category:** Responsive Design
- **Affected Feature:** VSCodeMode mobile layout
- **Status:** Resolved & Verified
- **Environment:** Chromium 390x844 & 1440x900
- **Files:** `src/components/workbench/WorkbenchShell.tsx`, `src/components/workbench/WorkbenchActivityBar.tsx`
- **Verification / Repro:** Verified in REG-A11Y-RESP (390px, 768px, 1440px) and RSP-01 (7 viewports).
- **Details / Root Cause:** Switched Activity Bar below 640px to compact horizontal bottom bar; editorWidth=380px, 0 horizontal overflow.
- **Resolution:** Completed in Phase 3.
- **Complexity:** Medium | **Roadmap Phase:** Phase D

## BUG-019 [P3] — ESLint emits 133 legacy warnings (0 errors)

- **Category:** Code Quality
- **Affected Feature:** src/ and apps/marketing/
- **Status:** Partially Resolved (Tracking Debt)
- **Environment:** npm run lint
- **Files:** `src/`, `apps/marketing/`
- **Verification / Repro:** npm run lint exits 0 with 0 errors, 133 warnings.
- **Details / Root Cause:** Reduced from 140 to 133 warnings (0 errors): 118 no-explicit-any, 9 only-export-components, 6 exhaustive-deps. Kept as documented technical debt.
- **Resolution:** Gradual typing cleanup in future PRs.
- **Complexity:** Medium | **Roadmap Phase:** Phase E

# GB Coder Audit — Confirmed Bug & Issue Report

Severity Summary: **P0 Critical: 0** | **P1 High: 3** | **P2 Medium: 7** | **P3 Low: 9** | **Total: 19**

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
- **Status:** Confirmed
- **Environment:** Production & Local
- **Files:** `apps/marketing/src/i18n/features.ts`, `src/App.tsx:2848`
- **Steps to Reproduce:** Open /features and compare against visiting /app/mpreview/abc12345 or /mpreview/abc12345.
- **Root Cause:** Verified: apps/marketing/src/i18n/features.ts advertises "Mobile preview QR code for instant real-device responsive verification"; src/App.tsx:2848-2872 renders "Legacy Mobile Preview Retired".
- **Recommended Fix:** Either remove/update marketing claims across locales or re-introduce a scoped QR live preview flow in /app/.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-005 [P2] — False-positive Session Recovered modal after IndexedDB save; Escape does not dismiss

- **Category:** Storage / UX
- **Affected Feature:** SessionRecoveryModal
- **Status:** Confirmed
- **Environment:** Chromium (local preview)
- **Files:** `src/App.tsx:513-530`, `src/components/SessionRecoveryModal.tsx`
- **Steps to Reproduce:** Create project, edit index.html, wait 1.8s for autosave, reload page, press Escape.
- **Root Cause:** Verified visually in panel-runtime-manager-1440.png and ide-390x844.png: after waiting 1800ms post-edit and reloading, AUDIT_EDIT_OK was already persisted and rendered in preview, yet SessionRecoveryModal blocked the UI and ignored Escape.
- **Recommended Fix:** Clear snapshotService autosave slot on successful IndexedDB flush and bind Escape key to dismiss without data loss.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-006 [P2] — DuckDB-WASM (and all WASM runtimes) lack local fallback when jsDelivr times out

- **Category:** Runtime Reliability / Offline
- **Affected Feature:** DuckDB-WASM 1.32.0 & CDN-loaded runtimes
- **Status:** Confirmed
- **Environment:** Chromium (mr11-browser-db-smoke.mjs)
- **Files:** `src/services/database/manifest.ts`, `src/services/nativeRuntime/mr10Manifest.ts`
- **Steps to Reproduce:** Run node scripts/mr11-browser-db-smoke.mjs --engine=duckdb under slow/flaky CDN conditions.
- **Root Cause:** Verified: mr11-browser-db-smoke.mjs --engine=duckdb exited 1 with net::ERR_CONNECTION_TIMED_OUT loading https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm (while fx04 succeeded earlier).
- **Recommended Fix:** Add secondary CDN mirror fallback, retry-with-backoff, and clearer user-facing offline/timeout recovery messaging.
- **Complexity:** Medium | **Roadmap Phase:** Phase C

## BUG-007 [P2] — Missing CSP and X-Content-Type-Options headers on marketing root / and /api/*

- **Category:** Security Headers
- **Affected Feature:** https://code.ladestack.in/ and /api/*
- **Status:** Confirmed
- **Environment:** Live Production
- **Files:** `vercel.json`
- **Steps to Reproduce:** Inspect response headers from GET https://code.ladestack.in/ and GET https://code.ladestack.in/api/health.
- **Root Cause:** Verified via prod-headers-check.jsonl: /app/*, /ide, /github/* emit COOP/COEP/CSP/nosniff, but / and /api/health omit CSP and X-Content-Type-Options.
- **Recommended Fix:** Add baseline security headers (X-Content-Type-Options: nosniff, Referrer-Policy, Permissions-Policy, CSP) for /(.*) without forcing COEP on marketing assets.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-008 [P2] — chunkRecovery offline probe runs before recovery guards and reports wrong error code

- **Category:** PWA / Chunk Recovery
- **Affected Feature:** src/utils/chunkRecovery.ts
- **Status:** Confirmed
- **Environment:** Node unit test & runtime
- **Files:** `src/utils/chunkRecovery.ts:232-260`, `scripts/verify-import-chunk-recovery.mjs:167`
- **Steps to Reproduce:** Run node scripts/verify-import-chunk-recovery.mjs.
- **Root Cause:** Verified: purgeAndReload() checks isOriginReachable() (relative fetch "/app/index.html") before runRecoveryGuards(), returning CHUNK_LOAD_BLOCKED_UNSAVED with "You are currently offline.", failing verify-import-chunk-recovery.mjs test 05c.
- **Recommended Fix:** Use distinct error code (e.g. CHUNK_LOAD_OFFLINE) for offline probe failure and run/mock probe cleanly in unit tests.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-009 [P2] — 2 unlabeled <input> elements inside unified IDE DOM

- **Category:** Accessibility
- **Affected Feature:** IDE Explorer / Workbench inputs
- **Status:** Confirmed
- **Environment:** Chromium (1440x900)
- **Files:** `src/components/vscode/FileTreeView.tsx`
- **Steps to Reproduce:** Open IDE project and inspect <input> elements with no label/aria-label.
- **Root Cause:** Verified via A11Y-01 DOM scan: 75/75 buttons labeled, 0 native selects, but 2 of 5 inputs lacked aria-label, aria-labelledby, associated <label>, or placeholder.
- **Recommended Fix:** Add aria-label to hidden file/folder upload inputs and any unlabeled inputs.
- **Complexity:** Small | **Roadmap Phase:** Phase C

## BUG-010 [P2] — Documentation and marketing claims drift (Vite v5.4, zero telemetry, ZIP permissions, debugger docs)

- **Category:** Docs / Marketing Accuracy
- **Affected Feature:** README.md, marketing, docs/RUNTIME_GUIDE.md
- **Status:** Confirmed
- **Environment:** Repo inspection
- **Files:** `README.md`, `apps/marketing/src/i18n/features.ts`, `docs/RUNTIME_GUIDE.md`
- **Steps to Reproduce:** Compare README.md, /features, and docs/RUNTIME_GUIDE.md against package.json and src/.
- **Root Cause:** Verified: README.md & marketing homepage show Vite v5.4 (actual vite ^7.3.8); features.ts claims zero telemetry (consent-gated Vercel Analytics + GA4 exist) & ZIP file permissions; docs/RUNTIME_GUIDE.md says step debugging is disabled though fx-04 added JS/TS jsDebugAdapter.ts.
- **Recommended Fix:** Reconcile version numbers, telemetry disclosure, ZIP limitations, and JS/TS debugger docs across all locales.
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

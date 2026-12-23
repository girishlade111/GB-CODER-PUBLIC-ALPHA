# Prioritized Remediation Roadmap

No fixes were implemented during this audit-only engagement. Recommended execution order:

## Phase A — Security & Supply Chain (Critical / High)
- **BUG-003 (P1, Medium) — RESOLVED & VERIFIED (2026-12-22, Phase 1 Complete):** Replaced flat overrides with scoped `astro.svgo` overrides (`css-what: 8.1.0`, `css-select: 7.0.0` resolving `domutils@4.1.2`, `dom-serializer@3.2.0`, `entities@9.0.0`) in root `package.json` and `apps/marketing/package.json`; pinned `monaco-editor: 0.52.2` in root `package.json` (prevents peer bump to `0.58.0`/vulnerable `dompurify`); regenerated root `package-lock.json` cleanly via npm (zero manual edits); fixed TS 5.9 `BufferSource` typing in `src/services/backup/backupCrypto.ts`. Verified clean `npm ci` (isolated + root: 828 pkgs, marketing standalone: 213 pkgs), full `npm ls --all` (`0` problems, `EXIT:0`, both `overridden`), SVGO ESM+CJS suites, `typecheck` (`EXIT:0`), `audit:backup` (`40/40`), `build:ide` (`EXIT:0`), `build:marketing` (`EXIT:0`, 240 pages), and all 5 `npm audit` checks (`0` vulnerabilities).

## Phase B — High-Priority Broken Features
- **BUG-001 (P1, Small) — RESOLVED & VERIFIED (2026-12-22):** Replaced hardcoded `gemini-1.5-flash` in `api/ai/inline-completion.js` with env-configurable `DEFAULT_MODEL` (`gemini-3-flash-preview`) + validated `body.model` + retired `1.5-*` guard + client model forwarding in `inlineCopilotService.ts`.
- **BUG-002 (P1, Small) — RESOLVED & VERIFIED (2026-12-22):** Updated `geminiProvider.ts` and `providerCatalog.ts` to live Gemini models (`gemini-3-flash-preview` default, `gemini-3.1-pro-preview`, legacy `2.5-*`), removed retired `1.5-*` and obsolete `2.0-flash-exp`, made `testConnection()` respect `modelId`, and guarded `providerRegistry.ts` against stored retired `1.5-*` IDs.
  - Note: No unauthorized paid live Gemini calls executed; mock/unit/security suites passed (`38/38`, `40/40`, `13/13`, `10/10`).

## Phase C — Medium-Priority Functional, Security & UX Issues
- **BUG-004 (P2, Small) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Kept legacy `/mpreview/:id` retired in `src/App.tsx`; removed QR mobile live preview claims across all 9 locales in `apps/marketing/src/i18n/features.ts` and `home.ts`.
- **BUG-005 (P2, Small) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Cleared `snapshotService` autosave slot on confirmed IndexedDB flush and `onRestore`; added `shouldSave` guard in `useAutoSave.ts`; bound `Escape` + close button + dialog ARIA semantics in `SessionRecoveryModal.tsx` without discarding saved data.
- **BUG-006 (P2, Medium) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Added pinned DuckDB-WASM 1.32.0 secondary mirrors (`esm.sh`, `unpkg.com`), shared `src/services/database/assetLoader.ts` with `gb-coder-runtime-assets-v1` CacheStorage persistence, SHA-256 + byte-length verification, retry-with-backoff, `DB_ASSET_FETCH_FAILED`, and `esm.sh` SW caching. Verified live via `mr11-browser-db-smoke.mjs --engine=duckdb` (`PASS: duckdb`).
- **BUG-007 (P2, Small) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Added baseline `/(.*)` and strict `/api/(.*)` CSP + `nosniff` + `Referrer-Policy` headers in `vercel.json` and `scripts/preview-combined.mjs` without forcing COEP on marketing assets; preserved COOP/COEP/WASM/worker CSP on IDE routes. Verified via `audit-headers.mjs` (10/10).
- **BUG-008 (P2, Small) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Reordered recovery guards before offline probe in `src/utils/chunkRecovery.ts`, separated `CHUNK_LOAD_OFFLINE` from `CHUNK_LOAD_BLOCKED_UNSAVED`, registered `flushProjectSave()` guard in `src/App.tsx`, and preserved runtime/CDN caches. Verified via `verify-import-chunk-recovery.mjs` (15/15).
- **BUG-009 (P2, Small) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Added accessible labels to hidden `explorer-file-input` and `explorer-folder-input` in `VSCodeMode.tsx`, rename/draft inputs in `FileTreeView.tsx`, and 5 inputs in `WorkbenchSettingsModal.tsx`. Verified live in Chromium (`UNLABELED_COUNT=0 / TOTAL=2`).

## Phase D — Low-Priority Polish & Documentation Sync
- **BUG-010 (P2/D, Small) — RESOLVED & VERIFIED (2026-12-23, Phase 2):** Updated `README.md` (Vite 7.3, TypeScript 5.9), reconciled consent-gated analytics & ZIP export permissions across all 9 locales in `apps/marketing/src/i18n/features.ts`, and updated `docs/RUNTIME_GUIDE.md` for `jsDebugAdapter.ts`.
- **BUG-017 (P3, Small):** Rebuild local `dist/` when checking parity against live prod.
- **BUG-018 (P3, Medium):** Improve narrow mobile IDE toolbar ergonomics (<640px).

## Phase E — Test Infrastructure Improvements
- **BUG-011..016, BUG-019 (P3, Small-Medium):** Update outdated test assumptions in `verify-deploy-config.mjs --verify-release`, `webcontainer-lifecycle-hardening-tests.mjs`, `e2e-phase08-webcontainer-smoke.mjs`, `e2e-workspace-app.mjs`, and `e2e-phase2-workbench.mjs`; close dangling handle in `fx06-tests.mjs`; gradually clean 144 ESLint warnings.

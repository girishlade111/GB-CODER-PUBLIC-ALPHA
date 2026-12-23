# Prioritized Remediation Roadmap

No fixes were implemented during this audit-only engagement. Recommended execution order:

## Phase A — Security & Supply Chain (Critical / High)
- **BUG-003 (P1, Medium) — RESOLVED & VERIFIED (2026-12-22, Phase 1 Complete):** Replaced flat overrides with scoped `astro.svgo` overrides (`css-what: 8.1.0`, `css-select: 7.0.0` resolving `domutils@4.1.2`, `dom-serializer@3.2.0`, `entities@9.0.0`) in root `package.json` and `apps/marketing/package.json`; pinned `monaco-editor: 0.52.2` in root `package.json` (prevents peer bump to `0.58.0`/vulnerable `dompurify`); regenerated root `package-lock.json` cleanly via npm (zero manual edits); fixed TS 5.9 `BufferSource` typing in `src/services/backup/backupCrypto.ts`. Verified clean `npm ci` (isolated + root: 828 pkgs, marketing standalone: 213 pkgs), full `npm ls --all` (`0` problems, `EXIT:0`, both `overridden`), SVGO ESM+CJS suites, `typecheck` (`EXIT:0`), `audit:backup` (`40/40`), `build:ide` (`EXIT:0`), `build:marketing` (`EXIT:0`, 240 pages), and all 5 `npm audit` checks (`0` vulnerabilities).

## Phase B — High-Priority Broken Features
- **BUG-001 (P1, Small) — RESOLVED & VERIFIED (2026-12-22):** Replaced hardcoded `gemini-1.5-flash` in `api/ai/inline-completion.js` with env-configurable `DEFAULT_MODEL` (`gemini-3-flash-preview`) + validated `body.model` + retired `1.5-*` guard + client model forwarding in `inlineCopilotService.ts`.
- **BUG-002 (P1, Small) — RESOLVED & VERIFIED (2026-12-22):** Updated `geminiProvider.ts` and `providerCatalog.ts` to live Gemini models (`gemini-3-flash-preview` default, `gemini-3.1-pro-preview`, legacy `2.5-*`), removed retired `1.5-*` and obsolete `2.0-flash-exp`, made `testConnection()` respect `modelId`, and guarded `providerRegistry.ts` against stored retired `1.5-*` IDs.
  - Note: No unauthorized paid live Gemini calls executed; mock/unit/security suites passed (`38/38`, `40/40`, `13/13`, `10/10`).

## Phase C — Medium-Priority Functional, Security & UX Issues
- **BUG-004 (P2, Small):** Align marketing QR Mobile Preview claims with `/app/` retired status (or restore feature).
- **BUG-005 (P2, Small):** Clear `snapshotService` autosave slot on IndexedDB flush; bind `Escape` to dismiss `SessionRecoveryModal`.
- **BUG-006 (P2, Medium):** Add CDN mirror fallback + retry backoff for WASM/DB runtimes (DuckDB-WASM resilience).
- **BUG-007 (P2, Small):** Add baseline security headers (CSP, `nosniff`, Referrer-Policy) for `/` and `/api/*` in `vercel.json`.
- **BUG-008 (P2, Small):** Separate offline probe error code from `CHUNK_LOAD_BLOCKED_UNSAVED` in `chunkRecovery.ts`.
- **BUG-009 (P2, Small):** Add `aria-label` to 2 unlabeled `<input>` elements in IDE explorer.

## Phase D — Low-Priority Polish & Documentation Sync
- **BUG-010 (P2/D, Small):** Sync Vite version (`v7.3.8`), telemetry disclosures, ZIP permission claim, and JS/TS debugger docs.
- **BUG-017 (P3, Small):** Rebuild local `dist/` when checking parity against live prod.
- **BUG-018 (P3, Medium):** Improve narrow mobile IDE toolbar ergonomics (<640px).

## Phase E — Test Infrastructure Improvements
- **BUG-011..016, BUG-019 (P3, Small-Medium):** Update outdated test assumptions in `verify-deploy-config.mjs --verify-release`, `webcontainer-lifecycle-hardening-tests.mjs`, `e2e-phase08-webcontainer-smoke.mjs`, `e2e-workspace-app.mjs`, and `e2e-phase2-workbench.mjs`; close dangling handle in `fx06-tests.mjs`; gradually clean 144 ESLint warnings.

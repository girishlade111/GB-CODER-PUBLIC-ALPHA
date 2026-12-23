# Prioritized Remediation Roadmap

No fixes were implemented during this audit-only engagement. Recommended execution order:

## Phase A — Security & Supply Chain (Critical / High)
- **BUG-003 (P1, Medium):** Monitor/update `astro`/`svgo`/`css-select` to resolve `domutils <= 4.0.2` (do not use `npm audit fix --force`). Re-run `npm audit`, `npm run build`, and marketing route checks.

## Phase B — High-Priority Broken Features
- **BUG-001 (P1, Small):** Update `api/ai/inline-completion.js:58` from retired `gemini-1.5-flash` to live Gemini Flash model.
- **BUG-002 (P1, Small):** Update `geminiProvider.ts:277` and `providerCatalog.ts:101,111` to live Gemini models.
  - Regression tests: live BYOK `testConnection()` and inline-completion smoke.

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

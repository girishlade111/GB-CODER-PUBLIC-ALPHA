# Security & Supply-Chain Audit

## 1. Dependency Audits (`npm audit`)

| Workspace | Critical | High | Moderate | Low | Total |
| --- | --- | --- | --- | --- | --- |
| Root (`package.json`) | 0 | 0 | 0 | 0 | 0 |
| Root prod (`--omit=dev`) | 0 | 0 | 0 | 0 | 0 |
| Marketing (`apps/marketing`) | 0 | 0 | 0 | 0 | 0 |
| Standalone (`standalone/static-editor`) | 0 | 0 | 0 | 0 | 0 |
| Server (`server/`) | 0 | 0 | 0 | 0 | 0 |

Note: **0 vulnerabilities** across all 5 workspaces after Phase 1 scoped `astro.svgo` overrides (`css-what: 8.1.0`, `css-select: 7.0.0`). Isolated clean `npm ci` passed for root (**828 pkgs**) and marketing (**213 pkgs**); `npm ls --all` exited `0`.

## 2. Static Source & Build Scan

- **Source files scanned:** 687
- **Built `dist/` files scanned:** 247
- **Leaked secret patterns in `dist/`:** **0**
- **Legacy `localhost:3001` PTY refs in `src/`:** **0**
- **`postMessage('*')` hits:** 3 (all child-to-parent inside opaque-origin `srcDoc` iframes: `consoleBridge.ts`, `dotnetBundle.ts`)
- **Deprecated Gemini model IDs:** **0 live refs** (2 comment hits documenting retirement of `gemini-1.5-*` in `api/ai/inline-completion.js` and `api/vision-to-code.js`).

## 3. Security Headers (Local Post-Phase-3 Build vs Live Prod)

| Route | Local Combined Preview (Post-Phase-3) | Live Prod (`b81ca588047d0b567e450d6f9b2cc2d56e33be35`, Pre-Deploy) |
| --- | --- | --- |
| `/` | 200, CSP (no `unsafe-eval`), `nosniff`, no COEP | 200, **missing** CSP & `nosniff` until deploy |
| `/app/` | 200, COOP `same-origin`, COEP `require-corp`, CSP, `nosniff` | 200, COOP, COEP, CSP, `nosniff` |
| `/ide` | 200, COOP, COEP, CSP, `nosniff` | 200, COOP, COEP, CSP, `nosniff` |
| `/github/octocat/hello-world` | 200, COOP, COEP, CSP, `nosniff` | 200, COOP, COEP, CSP, `nosniff` |
| `/preview-popout` | 200, COOP, COEP, CSP, `nosniff` | - |
| `/api/health` | 200, `default-src 'none'` CSP, `nosniff` | 200, **missing** CSP & `nosniff` until deploy |
| `/api/sandbox/execute` | 404 | 404 |

## 4. Isolation & Existing Security Test Suites

All existing security suites passed: `audit-api-byok-security.mjs`, `audit-sandbox-command-security.mjs`, `phase1h-security-acceptance-tests.mjs`, `phase1h1-security-tests.mjs`, `phase5-security-hardening-tests.mjs`, `verify-byok-security-gate.mjs`, `mr00-browser-only-execution-tests.mjs`, `e2e-import-trust-gating.mjs`, `fx02` SRI corruption rejection, and `fx04` opaque iframe isolation.

## 5. Untested Security Areas

- Live authenticated Supabase RLS cross-tenant attack tests (requires test accounts)
- Live Upstash Redis short-link rate-limiting tests (requires credentials)
- Aggressive production fuzzing/scanning (intentionally excluded in audit-only mode)

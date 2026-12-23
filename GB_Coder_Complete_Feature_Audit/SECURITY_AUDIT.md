# Security & Supply-Chain Audit

## 1. Dependency Audits (`npm audit`)

| Workspace | Critical | High | Moderate | Low | Total |
| --- | --- | --- | --- | --- | --- |
| Root (`package.json`) | 0 | 4 | 0 | 0 | 4 |
| Root prod (`--omit=dev`) | 0 | 4 | 0 | 0 | 4 |
| Marketing (`apps/marketing`) | 0 | 4 | 0 | 0 | 4 |
| Standalone (`standalone/static-editor`) | 0 | 0 | 0 | 0 | 0 |
| Server (`server/`) | 0 | 0 | 0 | 0 | 0 |

Note: The 4 HIGH entries across root/root-prod/marketing trace to one build-time chain: `astro >= 5.16.0 -> svgo -> css-select -> domutils <= 4.0.2` (2 High: `GHSA-42h4-gpjh-8xhf`, `GHSA-67qx-9g9r-35qr`; 4 Moderate). Zero browser-bundle exposure. Do **not** run `npm audit fix --force`, which downgrades Astro to `5.15.9`.

## 2. Static Source & Build Scan

- **Source files scanned:** 686
- **Built `dist/` files scanned:** 247
- **Leaked secret patterns in `dist/`:** **0**
- **Legacy `localhost:3001` PTY refs in `src/`:** **0**
- **`postMessage('*')` hits:** 3 (all child-to-parent inside opaque-origin `srcDoc` iframes: `consoleBridge.ts`, `dotnetBundle.ts`)
- **Deprecated Gemini model IDs:** Caught in `api/ai/inline-completion.js:58`, `geminiProvider.ts:41,50,277`, `providerCatalog.ts:101,111` (BUG-001, BUG-002).

## 3. Live Production Security Headers

| Route | Status | COOP | COEP | CSP | X-Content-Type-Options |
| --- | --- | --- | --- | --- | --- |
| `/` | 200 | missing | missing | **missing** | **missing** |
| `/app/` | 200 | `same-origin` | `require-corp` | present | `nosniff` |
| `/ide` | 200 | `same-origin` | `require-corp` | present | `nosniff` |
| `/github/octocat/hello-world` | 200 | `same-origin` | `require-corp` | present | `nosniff` |
| `/api/health` | 200 | missing | missing | **missing** | **missing** |
| `/api/sandbox/execute` | 404 | - | - | - | - |

## 4. Isolation & Existing Security Test Suites

All existing security suites passed: `audit-api-byok-security.mjs`, `audit-sandbox-command-security.mjs`, `phase1h-security-acceptance-tests.mjs`, `phase1h1-security-tests.mjs`, `phase5-security-hardening-tests.mjs`, `verify-byok-security-gate.mjs`, `mr00-browser-only-execution-tests.mjs`, `e2e-import-trust-gating.mjs`, `fx02` SRI corruption rejection, and `fx04` opaque iframe isolation.

## 5. Untested Security Areas

- Live authenticated Supabase RLS cross-tenant attack tests (requires test accounts)
- Live Upstash Redis short-link rate-limiting tests (requires credentials)
- Aggressive production fuzzing/scanning (intentionally excluded in audit-only mode)

# Security Policy

## Supported Versions

Only the current active development branch and the latest deployed release receive security updates.

| Branch / Release | Supported |
| --- | --- |
| `main` | Yes |
| Older pre-alpha tags and standalone snapshots | No |

## Reporting a Vulnerability

If you discover a security vulnerability in GB Coder, please report it responsibly rather than opening a public issue:

- **Email**: `girishlade111@gmail.com`
- **Include**: Affected file/route, reproduction steps or proof-of-concept, potential impact, and any suggested mitigation.

You can expect an acknowledgment within 72 hours and coordinated disclosure once a fix is verified.

## Security Architecture and Boundaries

- **Preview and Worker Isolation**: Untrusted preview origins and native WASM runtime iframes run sandboxed without `allow-same-origin` on untrusted origins, with strict `postMessage` origin verification, CSP `srcDoc` policies, and manual redirect blocking inside worker fetch wrappers.
- **Cross-Origin Isolation (COOP/COEP)**: `/app/*`, `/ide`, and `/github/*` enforce `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(self), geolocation=()`.
- **Runtime Asset Integrity**: All MR-10 native runtimes (`wasmer`, `micropython`, `quickjs`, `wasmoon`, `fengari`, `webr`, `swipl-wasm`), MR-11 database engines (`sqlite-wasm`, `pglite`, `duckdb-wasm`), and MR-12 compilers (`assemblyscript`, `wabt`, `@live-codes/clang-wasm`) pin exact upstream versions with SHA-256 checksums recorded in their manifests.
- **Zero Unauthorized Runtime Boot**: Opening the IDE, browsing templates, scanning workspaces, or viewing the Terminal tab never boots WebContainer or downloads WASM runtimes without explicit user action and workspace trust approval.
- **Project Execution Trust**: Cloned or imported external repositories require explicit user trust confirmation (`RepositoryTrustDialog`) before shell or dev-server execution. Incomplete or partial imports cannot auto-execute.
- **Import and Archive Bounds**: ZIP, GitHub repository, and URL imports enforce path traversal rejection, symlink blocking, byte/entry limits against decompression bombs, per-request timeouts, and SSRF private-IP/loopback blocking.
- **Credentials and AI BYOK**: User API keys are encrypted client-side before local storage (`credentialStore`) or sent over HTTPS directly from browser to serverless AI proxies with origin allowlist CORS, input validation, and no server-side secret persistence.
- **Output Redaction**: Native runtime stdout/stderr and task orchestration logs pass through `redactNativeOutput` to strip leaked tokens and secrets before UI display.
- **Cloud and Sharing**: Optional Supabase authentication isolates per-account GitHub browser caches, enforces RLS ownership on collections, and applies server-side `public_collection_items` sanitization triggers (`sanitize_public_collection_files`) to strip `.env` files and redact leaked credentials.
- **Database Guardrails**: `DatabaseManager` enforces destructive-SQL confirmation gates (`DROP`, `TRUNCATE`, unbounded `DELETE`, `ALTER ... DROP`), identifier quoting, parameterized queries, and 32 MB import limits.
- **Preview Router Provenance**: `PreviewRouter` rejects non-local preview URLs and allows only `localhost`, `127.0.0.1`, or `*.webcontainer-api.io` origins.

## Known Dependency Advisories (MR-15.1 Live Audit, 2026-12-20)

- **Resolved (MR-14 / MR-15)**: Upgraded `apps/marketing` from `astro@5.18.2` to `astro@7.5.2` + `@astrojs/react@7.1.10` with `passthroughImageService()`, removed unused duplicate `astro` from root `package.json`, and regenerated `apps/marketing/package-lock.json`.
- **Live GitHub Dependabot API (`state=open`, verified 2026-12-20)**: **15 open alerts total — 0 critical, 0 high, 14 medium, 1 low** (down from 49 alerts / 2 critical / 11 high prior to MR-14/MR-15):
  - `package-lock.json`: 8 alerts (7 medium: `glob`, `minimatch`, `css-what`; 1 low: `esbuild@0.27.7` Windows dev server).
  - `standalone/static-editor/package-lock.json`: 4 alerts (4 medium: `glob`, `minimatch`).
  - `apps/marketing/package-lock.json`: 3 alerts (3 medium: `css-what` via `svgo`/`css-select`).
  - `server/package-lock.json`: 0 alerts.
  - All 15 remaining alerts are build/dev-time transitive dependencies with zero browser-bundle exposure. Do NOT run `npm audit fix --force` (would downgrade `astro` to `5.15.9` and `vite-plugin-pwa` to `1.1.0`, reintroducing Critical/High advisories).
- **WebContainer Astro Starter Constraint**: In-browser `astro-starter` templates remain pinned to `astro@^5.4.2` because WebContainer runs Node `22.22.3` while Astro 7 requires Node `>=22.23.4`. Labeled experimental with security advisory notice.

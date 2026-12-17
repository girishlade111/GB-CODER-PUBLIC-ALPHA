# Security Policy

## Supported Versions

Only the current active development branch and the latest deployed release receive security updates.

| Branch / Release | Supported |
| --- | --- |
| `phase-00/security-foundation-stabilization` / `main` | Yes |
| Older pre-alpha tags and standalone snapshots | No |

## Reporting a Vulnerability

If you discover a security vulnerability in GB Coder, please report it responsibly rather than opening a public issue:

- **Email**: `girishlade111@gmail.com`
- **Include**: Affected file/route, reproduction steps or proof-of-concept, potential impact, and any suggested mitigation.

You can expect an acknowledgment within 72 hours and coordinated disclosure once a fix is verified.

## Security Architecture & Boundaries

- **Preview & Worker Isolation**: Untrusted preview origins and native WASM runtime iframes (`PHP`, `Python`, `C/C++`, `Java`) run sandboxed without `allow-same-origin` on untrusted origins, with strict `postMessage` origin verification, CSP `srcDoc` policies, and manual redirect blocking inside worker fetch wrappers.
- **Project Execution Trust**: Cloned or imported external repositories require explicit user trust confirmation (`RepositoryTrustDialog`) before WebContainer shell or dev-server execution; incomplete or partial imports cannot auto-execute.
- **Import & Archive Bounds**: ZIP, GitHub repository, and URL imports enforce path traversal rejection, symlink blocking, byte/entry limits against decompression bombs, per-request timeouts, and SSRF private-IP/loopback blocking.
- **Credentials & AI BYOK**: User API keys are encrypted client-side before local storage (`credentialStore`) or sent over HTTPS directly from browser to serverless AI proxies with origin allowlist CORS, input validation, and no server-side secret persistence.
- **Cloud & Sharing**: Optional Supabase authentication isolates per-account GitHub browser caches, enforces RLS ownership on collections, and applies server-side `public_collection_items` sanitization triggers (`sanitize_public_collection_files`) to strip `.env` files and redact leaked credentials.

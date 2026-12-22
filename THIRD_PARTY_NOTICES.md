# Third-Party Notices and Licensing Attribution

GB Coder is licensed under the MIT License (`LICENSE`). It bundles or integrates the following third-party open-source packages, hosted runtimes, database engines, compilers, and starter ecosystems. All required copyright, permission, and license notices are preserved below for distributed builds.

Reviewed: 2026-12-19 (MR-14).

## 1. Core Application Dependencies

| Package | Version Range | License | Notes / Attribution |
|---|---|---|---|
| `react`, `react-dom` | ^18.3.1 | MIT | Meta Platforms, Inc. and affiliates |
| `@monaco-editor/react` | ^4.6.0 | MIT | Microsoft Corporation / Suren Atoyan |
| `xterm`, `xterm-addon-fit` | ^5.3.0 / ^0.8.0 | MIT | Xterm.js authors |
| `esbuild-wasm` | 0.25.10 | MIT | Evan Wallace |
| `typescript`, `@typescript/ata` | ^5.5.3 / ^0.9.8 | Apache-2.0 / MIT | Microsoft Corporation |
| `@vue/compiler-sfc` | 3.5.40 | MIT | Evan You / Vue contributors |
| `isomorphic-git`, `@isomorphic-git/lightning-fs` | ^1.44.12 / ^4.10.5 | MIT | Isomorphic-Git contributors |
| `jszip` | ^3.10.1 | MIT OR GPL-3.0-or-later | Distributed under MIT election |
| `prettier` | ^3.6.2 | MIT | James Long and contributors |
| `@supabase/supabase-js` | ^2.118.0 | MIT | Supabase, Inc. |
| `@google/generative-ai` | ^0.24.1 | Apache-2.0 | Google LLC |
| `@upstash/redis` | ^1.38.0 | MIT | Upstash |
| `axios` | ^1.13.6 | MIT | Matt Zabriskie |
| `@vscode/codicons` | ^0.0.46-24 | CC-BY-4.0 | Microsoft Corporation (glyphs attributed per CC-BY-4.0) |
| `lucide-react` | ^0.344.0 | ISC | Lucide Contributors / Cole Bemis (Feather) |
| `qrcode.react` | ^4.2.0 | ISC | Paul O'Shannessy |
| `diff` | ^5.2.0 | BSD-3-Clause | Kevin Decker |
| `react-diff-viewer-continued` | ^3.4.0 | MIT | Contributors |
| `react-error-boundary` | ^6.0.0 | MIT | Brian Vaughn |
| `react-hot-toast` | ^2.6.0 | MIT | Timo Lins |
| `react-ga4` | ^2.1.0 | MIT | Pricewaiter |
| `html-to-image` | ^1.11.13 | MIT | bubkoo |
| `uuid` | ^13.0.0 | MIT | Robert Kieffer and contributors |
| `buffer` | ^6.0.3 | MIT | Feross Aboukhadijeh |
| `web-vitals` | ^5.1.0 | Apache-2.0 | Google LLC |
| `@vercel/analytics` | ^1.6.1 | MPL-2.0 | Vercel, Inc. |
| `vite-plugin-pwa` | ^1.3.0 | MIT | Anthony Fu |
| `@fontsource-variable/manrope` | ^5.3.0 | OFL-1.1 | Fontsource / Manrope authors (marketing site) |
| `react-aria-components` | ^1.22.1 | Apache-2.0 | Adobe (marketing site) |

Additional marketing site attributions are documented in `apps/marketing/THIRD_PARTY.md`.

## 2. Hosted and On-Demand Browser Runtimes

All WASM runtimes below are lazy-loaded only on explicit user execution intent inside isolated Web Workers.

| Runtime / Package | Pinned Version | License (SPDX) | Commercial Status | Notes |
|---|---|---|---|---|
| StackBlitz WebContainers (`@webcontainer/api`) | ^1.6.4 | MIT wrapper / Proprietary runtime | review-required | Wrapper is MIT. Hosted StackBlitz runtime requires a commercial license for commercial production SaaS deployments. |
| Pyodide (`pyodide`) | 0.27.8 | MPL-2.0 | approved | Loaded via jsDelivr inside isolated Web Worker. |
| MicroPython WASM (`@micropython/micropython-webassembly-pyscript`) | 1.29.0-6 | MIT | approved | SHA-256 verified `.mjs`, `.wasm`, and optional `ulab` binary. |
| QuickJS WASM (`quickjs-emscripten-core` + `@jitl/quickjs-wasmfile-release-sync`) | 0.32.0 | MIT | approved | SHA-256 verified sync/async WASM builds. |
| Wasmoon (Lua 5.4, `wasmoon`) | 1.16.0 | MIT | approved | SHA-256 verified `glue.wasm`. |
| Fengari (Lua 5.3, `fengari-web`) | 0.1.4 | MIT | approved | SHA-256 verified pure-JS UMD bundle. |
| webR (R WASM) | 0.6.1 | MIT / GPL-2.0-or-later (R core) | review-required | Loaded from `webr.r-wasm.org`; curated packages from `repo.r-wasm.org`. |
| SWI-Prolog WASM (`swipl-wasm`) | 8.3.1 | BSD-2-Clause | approved | SHA-256 verified `.wasm` and `.data` bundles. |
| Ruby WASM (`@ruby/wasm-wasi`, `@ruby/3.4-wasm-wasi`, `@bjorn3/browser_wasi_shim`) | 2.10.1 (Ruby 3.4; shim 0.4.2) | MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0) | approved | SHA-256 verified `ruby+stdlib.wasm` (30,635,497 bytes). |
| PHP WASM (`@php-wasm/universal`, `@php-wasm/web-8-3`) | 3.1.68 (PHP 8.3.37) | GPL-2.0-or-later AND PHP-3.01 | review-required | Runs in-process inside sandboxed Web Worker. Upstream npm packages are GPL-2.0-or-later (`WordPress/wordpress-playground` gitHead `5a816ff19c73305fcb917c56abdb7d048440a825`); bundled PHP engine is PHP-3.01. |
| WordPress Playground (`@wp-playground/wordpress`) | 6.7 / 3.1.68 | GPL-2.0-or-later | review-required | Pinned WP 6.7 core + SQLite integration at commit `5a816ff19c73305fcb917c56abdb7d048440a825`. |
| jq WASM (`jq-wasm`) | 3.0.0-jq-1.8.2 (jq 1.8.2) | MIT | approved | Loaded inside isolated Web Worker (`https://github.com/owenthereal/jq-wasm`, Copyright (c) 2024 Owen Ou; engine `https://github.com/jqlang/jq`). |
| Wasmer JS SDK (`@wasmer/sdk`) | 0.8.0 | MIT | approved | SHA-256 verified `wasmer_js_bg.wasm`. Executes precompiled WASI Preview 1 binaries only. |
| .NET WebAssembly host-bundle (`dotnet/runtime`, `Microsoft.NETCore.App.Runtime.Mono.browser-wasm`) | 8.0.34 (supported: 8.0 / 9.0 / 10.0) | MIT | approved | User-supplied precompiled `_framework/` bundles verified via SHA-256/384/512 before browser-only execution (Chromium-verified on .NET 8.0.34). |

## 3. Embedded Browser Databases and ORM Drivers

| Engine / Package | Pinned Version | License (SPDX) | Notes |
|---|---|---|---|
| SQLite WASM (`@sqlite.org/sqlite-wasm`) | 3.55.0-build1 | Apache-2.0 AND Blessing | SHA-256 verified `.mjs` and `sqlite3.wasm`. |
| PGlite (`@electric-sql/pglite`) | 0.6.3 | Apache-2.0 AND PostgreSQL | SHA-256 verified `pglite.wasm` and `pglite.data`. |
| DuckDB-WASM (`@duckdb/duckdb-wasm`) | 1.32.0 | MIT | SHA-256 verified `duckdb-eh.wasm` and worker JS. |
| Drizzle ORM (`drizzle-orm`) | 0.45.4 | Apache-2.0 | Proxy drivers for SQLite/PGlite. |
| Kysely (`kysely`) | 0.29.10 | MIT | Typed SQL query builder. |

## 4. Browser-Side Compilers and Toolchains

| Toolchain / Package | Pinned Version | License (SPDX) | Notes |
|---|---|---|---|
| AssemblyScript (`assemblyscript`) | 0.28.21 | Apache-2.0 | SHA-256 verified compiler JS/core. Emits `.wasm` and `.wat`. |
| WABT (`wabt`) | 1.0.39 | Apache-2.0 | SHA-256 verified `.wat` to `.wasm` toolkit. |
| Clang WASM (`@live-codes/clang-wasm`) | 0.3.0 (LLVM 22.1.8) | MIT | SHA-256 verified loader/toolchain; lazy-loads ~29 MB sysroot on demand. |

Evaluated and NOT integrated: CheerpJ (proprietary commercial SaaS licensing required) and doppiojvm@0.5.0 (unmaintained Java 6/7-era).

## 5. External Template Ecosystem Licenses

Template source files in `girishlade111/GB-CODER-TEMPLATES` include per-template `LICENSE` files. Starter scaffolding authored for GB Coder is MIT-licensed (except `wordpress-playground` under GPL-2.0-or-later). Upstream packages installed inside user workspaces carry their own licenses:
- **GSAP (`gsap-*` starters)**: GSAP Standard "No Charge" License (Webflow).
- **Remotion (`remotion-react-ts` starter)**: Free for individuals and teams of 3 or fewer; teams of 4 or more require a paid Remotion Company License for commercial use.
- **Apache-2.0 / MIT starters**: Governed by their respective upstream `LICENSE` files.

## 6. Required License Texts (Summary References)

- **Apache-2.0**: `@google/generative-ai`, `@typescript/ata` components (`typescript`), `web-vitals`, `react-aria-components`, `@sqlite.org/sqlite-wasm`, `@electric-sql/pglite`, `drizzle-orm`, `assemblyscript`, `wabt`. Text: `https://www.apache.org/licenses/LICENSE-2.0`
- **MPL-2.0**: `@vercel/analytics`, `pyodide`. Text: `https://mozilla.org/MPL/2.0/`
- **CC-BY-4.0**: `@vscode/codicons` (Copyright (c) Microsoft Corporation). Text: `https://creativecommons.org/licenses/by/4.0/`
- **BSD-2-Clause / BSD-3-Clause**: `swipl-wasm`, `diff` (Copyright (c) 2009-2015 Kevin Decker).
- **ISC**: `lucide-react`, `qrcode.react`.
- **GPL-2.0-or-later**: `wordpress-playground` (`@wp-playground/wordpress`), PHP-WASM (`@php-wasm/universal`, `@php-wasm/web-8-3`), R core (`webr`).

## 7. MR-15.1 Official Licensing Verification and Commercial Release Gates (2026-12-20)

1. **StackBlitz WebContainer API (`@webcontainer/api`)** — **Commercial Release Gate**
   - Source: `https://webcontainers.io/guides/commercial-usage`
   - Free for personal projects, OSS, prototypes, and POCs.
   - Commercial/for-profit production SaaS usage (serving customers, prospects, or employees) **strictly requires** a paid StackBlitz Enterprise/Commercial license and configured API key (`configureAPIKey(key)`).
   - No license purchased or bypassed; enforced as `commercialUseStatus: 'review-required'` in `RUNTIME_DESCRIPTORS`.
2. **WordPress Playground (`@wp-playground/wordpress`)** — **Copyleft Redistribution Gate**
   - Source: `https://github.com/WordPress/wordpress-playground/blob/trunk/LICENSE`
   - Licensed under **GPL-2.0-or-later**. Any distributed binary/derived work must remain GPL-2.0-or-later with corresponding source access and preserved copyright notices.
3. **webR (R compiled to WebAssembly)** — **Copyleft Redistribution Gate**
   - Source: `https://docs.r-wasm.org/webr/latest/` and `https://github.com/r-wasm/webr`
   - Core compiled R engine inherits **GPL-2.0-or-later** (some builds/distributions under GPLv3); companion JS tooling carries MIT notices. Dynamic CDN loading maintains a runtime boundary, while self-hosting/bundling modified WASM requires GPL source compliance.
4. **PHP-WASM (`@php-wasm/universal@3.1.68`, `@php-wasm/web-8-3@3.1.68`)** — **Copyleft Redistribution Gate**
   - Source: npm registry metadata (verified 2026-12-22) and `https://github.com/WordPress/wordpress-playground` (gitHead `5a816ff19c73305fcb917c56abdb7d048440a825`).
   - Both npm packages declare **GPL-2.0-or-later**; the bundled PHP 8.3.37 engine carries **PHP-3.01**. Preserved as `commercialUseStatus: 'review-required'` in `RUNTIME_DESCRIPTORS`.
5. **FX-02 Metadata Reconciliation (2026-12-22)**
   - `jq-wasm@3.0.0-jq-1.8.2` (MIT, `owenthereal/jq-wasm`, engine jq 1.8.2) replaces stale `jq-web@0.6.3` references.
   - `@ruby/wasm-wasi@2.10.1` + `@ruby/3.4-wasm-wasi@2.10.1` (MIT; CRuby 3.4 `BSD-2-Clause OR Ruby`) + `@bjorn3/browser_wasi_shim@0.4.2` (`MIT OR Apache-2.0`) reconciled across catalog, compatibility matrix, and notices.

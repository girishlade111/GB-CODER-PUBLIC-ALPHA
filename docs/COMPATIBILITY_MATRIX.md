# GB Coder Compatibility Matrix

Version: `2026.12.20-mr15.1` | Reviewed: 2026-12-20

Generated from `src/services/runtime/compatibilityMatrix.ts`. Covers 17 runtime/database engines, exact 50 original PDF framework/library entries, and exact 23 original PDF language roadmap entries (additional implemented entries listed separately below).

## 1. Runtime and Database Engines (17)

| ID | Name | Category | Version | Support | Verification | License | Commercial Status |
|---|---|---|---|---|---|---|---|
| `webcontainer` | WebContainer | container | 1.6.4 | experimental | source-inspection | Proprietary / StackBlitz Terms | review-required |
| `pyodide` | Pyodide | language-runtime | 0.27.8 | experimental | source-inspection | MPL-2.0 AND PSF-2.0 | approved |
| `php-wasm` | PHP-WASM | language-runtime | 3.1.68 (PHP 8.3.37) | experimental | source-inspection | GPL-2.0-or-later AND PHP-3.01 | review-required |
| `wordpress-playground` | WordPress Playground | language-runtime | 3.1.68 | experimental | source-inspection | GPL-2.0-or-later | review-required |
| `jq-wasm` | jq WASM | data-tool | 3.0.0-jq-1.8.2 (jq 1.8.2) | experimental | source-inspection | MIT | approved |
| `wasmer-js` | Wasmer JS SDK | wasm-vm | 0.8.0 | experimental | source-inspection | MIT | approved |
| `micropython-wasm` | MicroPython WASM | language-runtime | 1.29.0-6 | experimental | source-inspection | MIT | approved |
| `ruby-wasm` | Ruby.wasm | language-runtime | 2.10.1 (Ruby 3.4) | experimental | source-inspection | MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0) | approved |
| `dotnet-wasm` | .NET WASM | language-runtime | 8.0-10.0-host-bundle (8.0.34 verified) | experimental | browser-e2e | MIT | approved |
| `webr` | webR | language-runtime | 0.6.1 | experimental | source-inspection | GPL-2.0-or-later AND GPL-3.0-or-later AND MIT | review-required |
| `wasmoon` | Wasmoon | language-runtime | 1.16.0 | experimental | source-inspection | MIT | approved |
| `fengari` | Fengari | language-runtime | 0.1.4 | experimental | source-inspection | MIT | approved |
| `quickjs-wasm` | QuickJS WASM | language-runtime | 0.32.0 | experimental | source-inspection | MIT | approved |
| `swi-prolog-wasm` | SWI-Prolog WASM | language-runtime | 8.3.1 | experimental | source-inspection | BSD-2-Clause | approved |
| `sqlite-wasm` | SQLite WASM | database | 3.55.0-build1 | experimental | source-inspection | Apache-2.0 AND Blessing | approved |
| `pglite` | PGlite | database | 0.6.3 | experimental | source-inspection | Apache-2.0 AND PostgreSQL | approved |
| `duckdb-wasm` | DuckDB-WASM | database | 1.32.0 | experimental | source-inspection | MIT | approved |

## 2. Original PDF Frameworks and Libraries (50)

| ID | Framework | Ecosystem | Runtime | Version Pin | Status | Verification | Evidence |
|---|---|---|---|---|---|---|---|
| `react` | React | js-ts | `webcontainer` | react@^18.3.1 | ^19.0.0 | supported | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `vue` | Vue | js-ts | `webcontainer` | vue@^3.5.13 | supported | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `angular` | Angular | js-ts | `webcontainer` | @angular/core@^22.2.4 | experimental | browser-verified | `scripts/mr15-1-verify-remaining-js.mjs` |
| `svelte` | Svelte | js-ts | `webcontainer` | svelte@^5.x | experimental | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `solid` | SolidJS | js-ts | `webcontainer` | solid-js@^1.9.x | experimental | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `preact` | Preact | js-ts | `webcontainer` | preact@^10.25.x | ^11.x | experimental | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `nextjs` | Next.js | js-ts | `webcontainer` | next@16.4.x (Webpack + @next/swc-wasm-nodejs) | experimental | browser-verified | `scripts/mr15-1-verify-remaining-js.mjs` |
| `nuxt` | Nuxt | js-ts | `webcontainer` | nuxt@^3.15.x | ^4.x | experimental | source-inspection | `src/services/webcontainer/jsEcosystemDiagnostics.ts` |
| `sveltekit` | SvelteKit | js-ts | `webcontainer` | @sveltejs/kit@^2.x | experimental | source-inspection | `src/services/webcontainer/jsEcosystemDiagnostics.ts` |
| `remix` | Remix / React Router | js-ts | `webcontainer` | @react-router/dev@^7.x | @remix-run/dev@^2.x | experimental | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `astro` | Astro | js-ts | `webcontainer` | astro@^5.4.2 (Node 22 compatible) | experimental | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `gatsby` | Gatsby | js-ts | `webcontainer` | gatsby@^5.x (no sharp/lmdb plugins) | limited | source-inspection | `src/services/webcontainer/jsEcosystemDiagnostics.ts` |
| `vite` | Vite | js-ts | `webcontainer` | vite@^6.x | ^7.x | supported | browser-verified | `scripts/mr07-browser-ecosystem-smoke.mjs` |
| `express` | Express | js-ts | `webcontainer` | express@^4.21.x | ^5.x | supported | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `fastify` | Fastify | js-ts | `webcontainer` | fastify@^5.x | supported | browser-verified | `scripts/mr07-browser-ecosystem-smoke.mjs` |
| `nestjs` | NestJS | js-ts | `webcontainer` | @nestjs/core@^11.x | experimental | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `hono` | Hono | js-ts | `webcontainer` | hono@^4.x + @hono/node-server@^1.x | supported | browser-verified | `scripts/mr07-browser-ecosystem-smoke.mjs` |
| `koa` | Koa | js-ts | `webcontainer` | koa@^2.15.x | ^3.x | supported | browser-verified | `reports/mr14-js-frameworks-browser.json` |
| `py-numpy` | NumPy | python | `pyodide` | pyodide@0.27.8 | supported | browser-smoke | `scripts/mr08-browser-python-smoke.mjs` |
| `py-pandas` | Pandas | python | `pyodide` | pyodide@0.27.8 | supported | browser-smoke | `scripts/mr08-browser-python-smoke.mjs` |
| `py-scipy` | SciPy | python | `pyodide` | pyodide@0.27.8 | experimental | manifest-audit | `src/services/nativeRuntime/pythonEcosystem.ts` |
| `py-matplotlib` | Matplotlib | python | `pyodide` | pyodide@0.27.8 | experimental | manifest-audit | `src/services/nativeRuntime/pythonEcosystem.ts` |
| `py-scikit-learn` | scikit-learn | python | `pyodide` | pyodide@0.27.8 | experimental | manifest-audit | `src/services/nativeRuntime/pythonEcosystem.ts` |
| `py-sympy` | SymPy | python | `pyodide` | pyodide@0.27.8 | experimental | manifest-audit | `src/services/nativeRuntime/pythonEcosystem.ts` |
| `py-networkx` | NetworkX | python | `pyodide` | pyodide@0.27.8 | experimental | manifest-audit | `src/services/nativeRuntime/pythonEcosystem.ts` |
| `py-pytest` | pytest | python | `pyodide` | pyodide@0.27.8 | experimental | browser-smoke | `scripts/mr08-browser-python-smoke.mjs` |
| `py-flask` | Flask | python | `pyodide` | not-in-lockfile | limited | manifest-audit | `src/services/orchestration/packageManager.ts` |
| `py-django` | Django | python | `pyodide` | not-in-lockfile | unsupported | manifest-audit | `src/services/orchestration/packageManager.ts` |
| `py-fastapi` | FastAPI | python | `pyodide` | not-in-lockfile | limited | manifest-audit | `src/services/orchestration/packageManager.ts` |
| `php-wordpress` | WordPress | php | `wordpress-playground` | 6.7 / 3.1.68 | experimental | browser-smoke | `scripts/mr09-browser-php-wp-ruby-smoke.mjs` |
| `php-laravel` | Laravel | php | `php-wasm` | vendor-only | unsupported | manifest-audit | `src/services/orchestration/packageManager.ts` |
| `php-symfony` | Symfony | php | `php-wasm` | vendor-only | limited | manifest-audit | `src/services/nativeRuntime/phpWordPressRubyEcosystem.ts` |
| `php-slim` | Slim | php | `php-wasm` | vendor-only | limited | manifest-audit | `src/services/nativeRuntime/phpWordPressRubyEcosystem.ts` |
| `rb-rails` | Rails | ruby | `ruby-wasm` | unsupported | unsupported | manifest-audit | `src/services/nativeRuntime/phpWordPressRubyEcosystem.ts` |
| `rb-sinatra` | Sinatra | ruby | `ruby-wasm` | vendor-only | limited | manifest-audit | `src/services/nativeRuntime/phpWordPressRubyEcosystem.ts` |
| `rb-hanami` | Hanami | ruby | `ruby-wasm` | unsupported | unsupported | manifest-audit | `src/services/nativeRuntime/phpWordPressRubyEcosystem.ts` |
| `dotnet-blazor-wasm` | Blazor WebAssembly | dotnet | `dotnet-wasm` | 8.0.34 verified (8.0 / 9.0 / 10.0) | precompiled-only | browser-smoke | `scripts/fx02-dotnet-browser-smoke.mjs` |
| `dotnet-razor-components` | Razor Components | dotnet | `dotnet-wasm` | 8.0.34 verified (8.0 / 9.0 / 10.0) | precompiled-only | browser-smoke | `scripts/fx02-dotnet-browser-smoke.mjs` |
| `r-ggplot2` | ggplot2 | r | `webr` | 4.0.3 (webR 0.6.1) | experimental | browser-smoke | `scripts/mr13-browser-orchestration-smoke.mjs` |
| `r-dplyr` | dplyr | r | `webr` | 1.2.1 (webR 0.6.1) | experimental | browser-smoke | `scripts/mr13-browser-orchestration-smoke.mjs` |
| `r-tidyr` | tidyr | r | `webr` | 1.3.2 (webR 0.6.1) | experimental | browser-smoke | `scripts/mr13-browser-orchestration-smoke.mjs` |
| `r-readr` | readr | r | `webr` | 2.2.0 (webR 0.6.1) | experimental | browser-smoke | `scripts/mr13-browser-orchestration-smoke.mjs` |
| `r-shiny` | Shiny | r | `webr` | unsupported | unsupported | manifest-audit | `src/services/nativeRuntime/mr10Manifest.ts` |
| `lua-pure-modules` | Pure-Lua modules | lua | `wasmoon` | wasmoon@1.16.0 / fengari@0.1.4 | experimental | browser-smoke | `scripts/mr10-browser-smoke.mjs` |
| `lua-love2d` | LÖVE / Love2D | lua | `wasmoon` | unsupported | unsupported | manifest-audit | `src/services/nativeRuntime/mr10Manifest.ts` |
| `prolog-swi-dcgs` | SWI-Prolog DCGs | prolog | `swi-prolog-wasm` | swipl-wasm@8.3.1 | experimental | browser-smoke | `scripts/mr13-browser-orchestration-smoke.mjs` |
| `prolog-pengines` | Pengines | prolog | `swi-prolog-wasm` | unsupported | unsupported | manifest-audit | `src/services/nativeRuntime/mr10Manifest.ts` |
| `data-drizzle-orm` | Drizzle ORM | data | `sqlite-wasm` | 0.45.4 | experimental | manifest-audit | `src/services/database/ormDrivers.ts` |
| `data-kysely` | Kysely | data | `sqlite-wasm` | 0.29.10 | experimental | manifest-audit | `src/services/database/ormDrivers.ts` |
| `data-arrow-parquet` | Arrow / Parquet analytics | data | `duckdb-wasm` | duckdb-wasm@1.32.0 | experimental | browser-smoke | `scripts/mr11-browser-db-smoke.mjs` |

## 3. Original PDF Language Roadmap (23)

| ID | Language | Editor | Source Compile | Artifact Exec | Debug | Toolchain | Version | License |
|---|---|---|---|---|---|---|---|---|
| `javascript` | JavaScript | supported | interpreted | verified-browser | diagnostics-only | webcontainer / quickjs-emscripten-core | 1.6.4 / 0.32.0 | MIT wrapper / Proprietary runtime; MIT |
| `typescript` | TypeScript | supported | verified-browser | verified-browser | diagnostics-only | typescript / esbuild-wasm | ^5.5.3 / 0.25.10 | Apache-2.0 / MIT |
| `python` | Python | supported | interpreted | verified-browser | diagnostics-only | pyodide / micropython-wasm | 0.27.8 / 1.29.0-6 | MPL-2.0 / MIT |
| `php` | PHP | supported | interpreted | verified-browser | diagnostics-only | @php-wasm/universal / @php-wasm/web-8-3 | 3.1.68 (PHP 8.3.37) | GPL-2.0-or-later AND PHP-3.01 |
| `ruby` | Ruby | supported | interpreted | verified-browser | diagnostics-only | @ruby/wasm-wasi / @ruby/3.4-wasm-wasi | 2.10.1 (Ruby 3.4) | MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0) |
| `csharp` | C# (.NET) | supported | unsupported | precompiled-only | none | dotnet/runtime (Mono browser-wasm) | 8.0.34 (verified precompiled host) | MIT |
| `fsharp` | F# (.NET) | syntax-only | unsupported | precompiled-only | none | none | n/a | n/a |
| `vbnet` | VB.NET (.NET) | syntax-only | unsupported | precompiled-only | none | none | n/a | n/a |
| `r` | R | supported | interpreted | verified-browser | diagnostics-only | webR | 0.6.1 | MIT / GPL-2.0-or-later |
| `lua` | Lua | supported | interpreted | verified-browser | diagnostics-only | wasmoon / fengari-web | 1.16.0 (5.4) / 0.1.4 (5.3) | MIT |
| `prolog` | Prolog | supported | interpreted | verified-browser | diagnostics-only | swipl-wasm | 8.3.1 | BSD-2-Clause |
| `sql` | SQL | supported | interpreted | verified-browser | diagnostics-only | sqlite-wasm / pglite / duckdb-wasm | 3.55.0-build1 / 0.6.3 / 1.32.0 | Apache-2.0 AND Blessing / PostgreSQL / MIT |
| `rust` | Rust | supported | unsupported | precompiled-only | none | none | n/a | n/a |
| `c` | C | supported | verified-browser | verified-browser | diagnostics-only | @live-codes/clang-wasm | 0.3.0 (LLVM/Clang 22.1.8) | MIT |
| `cpp` | C++ | supported | verified-browser | verified-browser | diagnostics-only | @live-codes/clang-wasm | 0.3.0 (LLVM/Clang 22.1.8) | MIT |
| `go` | Go | supported | unsupported | precompiled-only | none | none | n/a | n/a |
| `zig` | Zig | syntax-only | unsupported | precompiled-only | none | none | n/a | n/a |
| `kotlin` | Kotlin | syntax-only | unsupported | precompiled-only | none | none | n/a | n/a |
| `dart` | Dart / Flutter Web | syntax-only | unsupported | precompiled-only | none | none | n/a | n/a |
| `swift` | Swift | syntax-only | unsupported | precompiled-only | none | none | n/a | n/a |
| `java` | Java | supported | unsupported | evaluated-blocked | none | CheerpJ (evaluated, not integrated) | n/a | Proprietary (Leaning Technologies) |
| `assemblyscript` | AssemblyScript | supported | verified-browser | verified-browser | diagnostics-only | assemblyscript | 0.28.21 | Apache-2.0 |
| `cobol-fortran` | COBOL / Fortran | syntax-only | unsupported | unsupported | none | none | n/a | n/a |

## 4. Additional Implemented Frameworks / Handlers (7)

| ID | Framework | Ecosystem | Runtime | Version Pin | Status | Verification | Evidence |
|---|---|---|---|---|---|---|---|
| `py-wsgi-stdlib` | Python WSGI (PEP 3333) | python | `pyodide` | pyodide@0.27.8 | supported | browser-smoke | `scripts/mr08-browser-python-smoke.mjs` |
| `py-asgi-stdlib` | Python ASGI (ASGI 3.0) | python | `pyodide` | pyodide@0.27.8 | supported | browser-smoke | `scripts/mr08-browser-python-smoke.mjs` |
| `php-stdlib` | PHP 8.3.37 (MVC / PSR-4) | php | `php-wasm` | 3.1.68 (PHP 8.3.37) | supported | browser-smoke | `scripts/mr09-browser-php-wp-ruby-smoke.mjs` |
| `rb-rack-stdlib` | Ruby Rack Handler | ruby | `ruby-wasm` | 2.10.1 (Ruby 3.4) | supported | browser-smoke | `scripts/mr09-browser-php-wp-ruby-smoke.mjs` |
| `db-sqlite-fts5` | SQLite FTS5 / SQL Studio | database-orm | `sqlite-wasm` | 3.55.0-build1 | experimental | browser-smoke | `scripts/mr11-browser-db-smoke.mjs` |
| `wasm-jq-filter` | jq JSON Processor | wasm-misc | `jq-wasm` | 3.0.0-jq-1.8.2 (jq 1.8.2) | supported | browser-smoke | `src/services/nativeRuntime/adapters/jqWorkerAdapter.ts` |
| `wasm-wasmer-wasi-p1` | Wasmer WASI Preview 1 | wasm-misc | `wasmer-js` | 0.8.0 | precompiled-only | browser-smoke | `scripts/mr10-browser-smoke.mjs` |

## 5. Additional Language Toolchains (3)

| ID | Language | Editor | Source Compile | Artifact Exec | Debug | Toolchain | Version | License |
|---|---|---|---|---|---|---|---|---|
| `wat` | WebAssembly Text (WAT) | supported | verified-browser | verified-browser | diagnostics-only | wabt | 1.0.39 | Apache-2.0 |
| `objc` | Objective-C | syntax-only | evaluated-blocked | evaluated-blocked | diagnostics-only | @live-codes/clang-wasm | 0.3.0 (LLVM/Clang 22.1.8) | MIT |
| `tinygo` | TinyGo | supported | unsupported | precompiled-only | none | none | n/a | n/a |

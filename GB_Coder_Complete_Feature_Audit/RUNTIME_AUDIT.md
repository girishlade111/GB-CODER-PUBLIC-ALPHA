# Runtime Engine & Compiler Audit

Every registered runtime in `src/services/runtime/runtimeCatalog.ts` (17 engines) plus all 3 compiler toolchains in `src/services/compiler/manifest.ts` were tested in real Chromium against real execution workloads.

| Runtime / Toolchain | Version | Status | Verified Output / Evidence |
| --- | --- | --- | --- |
| WebContainer | 1.6.4 | **PASS** | PASS (Vite TS) (PASS (Hono/Fastify)) |
| Pyodide | 0.27.8 | **PASS** | PASS (PASS (WSGI/ASGI/pytest)) |
| PHP-WASM | 3.1.68 (PHP 8.3.37) | **PASS** | PASS (PASS (POST /notes, /api/health)) |
| WordPress Playground | 3.1.68 (WP 6.7) | **PASS** | PASS (PASS (theme/plugin/SQLite snapshot)) |
| Ruby.wasm | 2.10.1 (Ruby 3.4.1) | **PASS** | PASS (PASS (Rack, Minitest)) |
| jq WASM | 3.0.0-jq-1.8.2 | **PASS** | PASS (sum=60, -r, -cS) (N/A) |
| Wasmer JS SDK | 0.8.0 | **PASS** | PASS (Hello WASI) (N/A) |
| MicroPython WASM | 1.29.0-6 | **PASS** | PASS (13ms, REPL=42) (PASS (VFS sync)) |
| QuickJS WASM | 0.32.0 | **PASS** | PASS (SUM=42, async) (PASS (NO_DOM/NO_NODE)) |
| Wasmoon | 1.16.0 | **PASS** | PASS (9ms, INTEROP_OK) (PASS) |
| Fengari | 0.1.4 | **PASS** | PASS (573ms, REPL=42) (PASS) |
| webR | 0.6.1 | **PASS** | PASS (MEAN_Y=4, plot=1) (PASS (out.csv, REPL=55)) |
| SWI-Prolog WASM | 8.3.1 | **PASS** | PASS (queries) (PASS (DCG, local Pengines)) |
| .NET WASM / Blazor | 8.0.34 verified | **PASS** | PASS (Mono worker) (PASS (Blazor @bind/@onclick)) |
| SQLite WASM | 3.55.0-build1 | **PASS** | PASS (PASS (tx rollback, FTS5, CSV, 32KB bin)) |
| PGlite | 0.6.3 | **PASS** | PASS (PASS (IdbFs, tx rollback, CRUD)) |
| DuckDB-WASM | 1.32.0 | **PASS** | PASS (30.8s) (PASS (CRUD/rollback/snap)) |
| AssemblyScript (compiler) | 0.28.21 | **PASS** | PASS (113B .wasm, compute=42) (PASS (type error diag)) |
| WABT (compiler) | 1.0.39 | **PASS** | PASS (54B .wasm, result=42) (PASS (syntax diag)) |
| Clang/LLVM WASM (compiler) | 0.3.0 / LLVM 22.1.8 | **PASS** | PASS (C_SUM=42, CPP_SUM=42) (PASS (undeclared sym diag)) |

## Architecture Compliance Verified

- **Browser-only execution:** Confirmed. `/api/sandbox/execute` returns `404` in production and `410` in Vite dev middleware.
- **Lazy boot:** Confirmed. Opening `/app/` and `/app/ide` makes **0** WASM/CDN/WebContainer requests until explicit user authorization.
- **Deterministic detection/ranking:** Confirmed. `mr01`, `mr02`, `mr03`, `mr04` suites passed without AI dependency.
- **CDN resilience (BUG-006 resolved):** DuckDB-WASM now uses pinned secondary mirrors (`esm.sh`, `unpkg.com`), SHA-256 verification, retry-with-backoff, and CacheStorage persistence; fresh Chromium `mr11-browser-db-smoke.mjs --engine=duckdb` PASSED in 30.8s.

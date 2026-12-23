# GB Coder Runtime, Database, Compiler & Workflow Guide

Last updated: 2026-12-23 (Phase 2 Remediation).

GB Coder executes every supported runtime, database, and compiler strictly inside your browser using WebAssembly, Web Workers, and optional StackBlitz WebContainers. There is zero hidden cloud execution or remote compilation.

## 1. Setup and Browser Requirements

- **Secure Context & Isolation**: WebContainer, shared-memory workers, and threaded WASM require HTTPS (or `http://localhost` / `http://127.0.0.1`), `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, and `SharedArrayBuffer`.
- **Supported Browsers**: Current Chromium (Chrome/Edge), Firefox, and Safari with COOP/COEP enabled.
- **Lazy Boot Guarantee**: Opening `/app/ide`, switching tabs, or opening the Terminal tab boots zero runtimes and downloads zero WASM binaries until you explicitly click **Run** or **Start Runtime** on a trusted project.

## 2. Runtime Manager & Multi-Runtime Workflows

Open **Runtime Manager** in the Activity Bar to:

- **Scan Workspace**: Passively detects languages, subprojects, manifests, and runnable targets without executing code.
- **Select Engine Override**: Choose between compatible runtimes (for example, `pyodide` vs `micropython-wasm` for Python, or `wasmoon` vs `fengari` for Lua).
- **Manage Sessions**: Start, stop, restart, interrupt, stop idle runtimes, stop all runtimes, or clear cached runtime assets.
- **Workflows & Tooling**:
  - **Tasks**: Run All / Stop All executes workspace targets in deterministic topological waves using `TaskOrchestrator`, with cycle detection and partial-failure isolation.
  - **Compiler**: Detects `.as`, `.wat`, `.c`, and `.cpp` entry files, compiles client-side via `ToolchainManager`, sends real diagnostics to the **Problems** panel, and validates emitted `.wasm` ABI headers (`validateWasmArtifact`).
  - **Tests**: Passively discovers `*.test.*`, `*.spec.*`, `test_*.py`, and `*_test.rb` tests. JS/TS tests execute via the active WebContainer terminal (`npm test`).
  - **Debug**: JavaScript/TypeScript supports browser-local step debugging (verified breakpoints, pause/step into/over/out, call stack, variables, and watch expressions) via `jsDebugAdapter.ts` inside an isolated Web Worker with network globals disabled (`connect-src 'none'`). Other browser WASM runtimes expose diagnostics and stdout/stderr only rather than fabricated step debugging.
- **Multi-Runtime Preview Router**: When two or more distinct runtimes expose active previews (for example, a WebContainer dev server plus a local virtual HTTP handler), **WorkbenchLivePreview** renders a route switcher tab bar backed by `PreviewRouter`. Only local and verified `*.webcontainer-api.io` origins are accepted.

## 3. Terminal & Package Management

- **TerminalRouter**: Each terminal session is bound to an explicit runtime engine with isolated input/output buffers, command history, and explicit interrupt (`Ctrl+C` / Stop) support.
- **JavaScript / TypeScript Packages**: Managed inside WebContainer using `npm` (supported), `yarn` classic (supported), or `pnpm` (experimental). Yarn Berry PnP is unsupported.
- **Ecosystem Packages Panel**: Manages curated client-side packages under sandbox CSP:
  - **Pyodide 0.27.8**: Lockfile-pinned packages (`numpy`, `pandas`, `scipy`, `matplotlib`).
  - **webR 0.6.1**: Curated `repo.r-wasm.org` packages (`ggplot2`, `dplyr`, `tidyr`, `readr`).
  - **Composer / RubyGems / Wasmer Registry**: Outbound registry installs are blocked by sandbox CSP. Vendor pure-PHP or pure-Ruby libraries inside your project workspace instead.

## 4. Embedded Browser Databases (Database Studio)

Open the **Database** sidebar panel to create, open, duplicate, delete, import, export, and snapshot browser-local databases:

- **SQLite WASM (`3.55.0-build1`)**: Relational embedded SQLite with binary import/export and inline cell editing for tables with a primary key.
- **PGlite (`0.6.3`)**: Local PostgreSQL WASM with `SERIAL`, `JSONB`, `ILIKE`, `RETURNING`, and parameterized `$1` queries.
- **DuckDB-WASM (`1.32.0`)**: Analytical SQL engine supporting CSV, JSON, and Parquet datasets (~34 MB lazy WASM download).

Destructive statements (`DROP`, `TRUNCATE`, unbounded `DELETE`, `ALTER ... DROP`) require explicit confirmation.

## 5. Browser-Side Compilers & Toolchains

- **AssemblyScript (`0.28.21`)**: Compiles `.as` / `.asc.ts` modules to `.wasm` and `.wat`.
- **WABT (`1.0.39`)**: Compiles `.wat` to validated `.wasm` and inspects imports/exports/WASI Preview 1 ABI.
- **Clang/LLVM (`@live-codes/clang-wasm@0.3.0`, LLVM `22.1.8`)**: Compiles and runs C and C++20 targeting `wasm32-wasi` (~29 MB lazy download). No POSIX sockets, `fork`, or native OS threads.
- **Precompiled-Only Languages**: Rust, Go, TinyGo, Zig, Swift, Kotlin, Dart/Flutter Web, C#, F#, and VB.NET cannot compile source code client-side. Compile locally to `wasm32-wasi` (or Blazor `_framework/`) and run precompiled artifacts.
- **Unsupported / Blocked**: Java (CheerpJ requires paid commercial SaaS license; doppiojvm is unmaintained), Objective-C (no Cocoa/AppKit frameworks), COBOL, and Fortran.

## 6. Known Limitations & Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `SharedArrayBuffer is not defined` | Missing COOP/COEP headers or non-HTTPS origin | Serve with `COOP: same-origin` and `COEP: require-corp` over HTTPS or `localhost`. |
| WebContainer install fails on native module (`sharp`, `lmdb`, `better-sqlite3`, `bcrypt`) | Native C/C++/Rust bindings cannot run in WebContainer | Remove native plugin or switch to pure-JS/WASM alternatives (e.g., `astro/assets/services/noop`). |
| Next.js Turbopack crash | Native Rust Turbopack binary unsupported | Use Webpack mode with `@next/swc-wasm-nodejs`. |
| Astro 7 engine mismatch in WebContainer | Astro 7+ requires Node `>=22.23.4`; WebContainer ships Node `22.22.3` | Pin Astro `5.x` inside WebContainer (note security advisory in `SECURITY.md`). |
| Python Flask/FastAPI/Django import fails | Not in Pyodide 0.27.8 lockfile; TCP sockets unsupported | Use pure-Python WSGI/ASGI stdlib handler templates. |
| Ruby Rails / PHP Laravel fail | Native gems/extensions, forks, TCP sockets, blocked Packagist/RubyGems | Use pure-Ruby Rack or pure-PHP MVC templates with vendored `vendor/` dependencies. |
| High memory usage after running multiple runtimes | Multiple WASM heaps active simultaneously | Click **Stop Idle** or **Stop All** in Runtime Manager. |

## 7. Official Upstream References

- StackBlitz WebContainers: `https://webcontainers.io/guides/commercial-usage`
- Pyodide: `https://pyodide.org/`
- MicroPython: `https://micropython.org/`
- QuickJS / quickjs-emscripten: `https://github.com/justjake/quickjs-emscripten`
- Wasmoon: `https://github.com/ceifa/wasmoon`
- Fengari: `https://fengari.io/`
- webR: `https://docs.r-wasm.org/webr/latest/`
- SWI-Prolog WASM: `https://www.swi-prolog.org/wasm/`
- Wasmer JS SDK: `https://docs.wasmer.io/sdk/wasmer-js`
- SQLite WASM: `https://sqlite.org/wasm/`
- PGlite: `https://pglite.dev/`
- DuckDB-WASM: `https://duckdb.org/docs/api/wasm/overview.html`
- AssemblyScript: `https://www.assemblyscript.org/`
- WABT: `https://github.com/WebAssembly/wabt`
- Clang WASM: `https://github.com/live-codes/clang-wasm`

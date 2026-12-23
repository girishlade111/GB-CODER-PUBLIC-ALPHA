# Performance & Stability Report

Measured on Windows 11 host, Node v26.4.0, Playwright Chromium headless (2026-12-23, commit `88b3a5e98796a338c14e4a6ecdc2678851bb548f`).

## Bundle & Startup Metrics

| Metric | Measured Value | Target / Note |
| --- | --- | --- |
| Initial critical JS (`verify:bundle`) | 520.3 kB raw (157.7 kB gzip) | Under 650 kB threshold; heavy chunks verified absent |
| Initial CSS | 178.9 kB raw (34.6 kB gzip) | Clean split |
| Cold dashboard load (`APP-01`) | 1232 ms | 12 initial requests, 0 eager WASM |
| PWA cold load (`FX-05`) | 1472 ms | 14 precache entries |
| PWA offline reload (`FX-05`) | 66 ms | Scoped cache eviction verified |
| Monaco 5,000-line update (`MON-02`) | 16 ms | Zero UI freeze |
| Responsive overflow (7 viewports) | 0 overflow | 1920x1080 down to 360x800; mobile 390px editor=380px |
| Unified `dist/` total | 65,871,980 bytes (~65.9 MB) | Includes 240 Astro static pages + icons |

## Runtime Smoke Execution Durations (Cold Start + Test Workload)

| Runtime / Test | Total Test Duration |
| --- | --- |
| micropython | 36.1s (PASS) |
| quickjs | 23.0s (PASS) |
| wasmoon | 22.1s (PASS) |
| fengari | 21.2s (PASS) |
| webr | 30.6s (PASS) |
| swi-prolog | 22.9s (PASS) |
| pglite | 33.2s (PASS) |
| duckdb | 30.8s (PASS) |
| orms | 23.3s (PASS) |
| wabt | 21.4s (PASS) |
| clang | 35.9s (PASS) |
| WebContainer MR-07 (Vite TS + Hono + Fastify) | 163.0s (PASS) |
| Pyodide MR-08 (Full scientific + pytest) | 70.9s (PASS) |
| PHP + WordPress 6.7 + Ruby 3.4 MR-09 | 28.0s (PASS) |
| .NET 8.0.34 Blazor + Mono Worker FX-02 | 25.9s (PASS) |

## Limitations

- Cold WASM runtimes download 1 MB to 34 MB from external CDNs on first activation; warm execution is typically 1-80 ms.
- Exact browser RAM peaks were not continuously profiled across multi-runtime sessions.

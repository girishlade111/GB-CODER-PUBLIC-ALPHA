# Performance & Stability Report

Measured on Windows 11 host, Node v26.4.0, Playwright Chromium headless (2026-12-22).

## Bundle & Startup Metrics

| Metric | Measured Value | Target / Note |
| --- | --- | --- |
| Initial critical JS (`verify:bundle`) | 519.5 kB raw (157.5 kB gzip) | Under 650 kB threshold; heavy chunks verified absent |
| Initial CSS | 178.8 kB raw (34.6 kB gzip) | Clean split |
| Cold dashboard load (`APP-01`) | 2942 ms | 12 initial requests, 0 eager WASM |
| PWA cold load (`FX-05`) | 1479 ms | 14 precache entries |
| PWA offline reload (`FX-05`) | 55 ms | Scoped cache eviction verified |
| Monaco 5,000-line update (`MON-02`) | 14 ms | Zero UI freeze |
| Responsive overflow (7 viewports) | 0 overflow | 1920x1080 down to 360x800 |
| Live production `dist/` total | 65.8 MB | Includes multi-locale Astro static pages + icons |

## Runtime Smoke Execution Durations (Cold Start + Test Workload)

| Runtime / Test | Total Test Duration |
| --- | --- |
| micropython | 49.3s (PASS) |
| quickjs | 38.1s (PASS) |
| wasmoon | 37.0s (PASS) |
| fengari | 44.1s (PASS) |
| webr | 40.1s (PASS) |
| swi-prolog | 29.5s (PASS) |
| pglite | 44.9s (PASS) |
| duckdb | 74.6s (FAIL) |
| orms | 59.0s (PASS) |
| wabt | 34.9s (PASS) |
| clang | 41.2s (PASS) |
| WebContainer MR-07 (Vite TS + Hono + Fastify) | 163.0s (PASS) |
| Pyodide MR-08 (Full scientific + pytest) | 70.9s (PASS) |
| PHP + WordPress 6.7 + Ruby 3.4 MR-09 | 28.0s (PASS) |
| .NET 8.0.34 Blazor + Mono Worker FX-02 | 25.9s (PASS) |

## Limitations

- Cold WASM runtimes download 1 MB to 34 MB from external CDNs on first activation; warm execution is typically 1-80 ms.
- Exact browser RAM peaks were not continuously profiled across multi-runtime sessions.

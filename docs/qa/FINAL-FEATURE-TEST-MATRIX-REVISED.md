# GB Coder — Final Feature Test Matrix (Revised)

Build `ed-a721aab9` | Starting commit `247d928c` | HEAD commit `1ef3d076` | Branch `main` | Phase `FINAL-QA-FIX-01` | Date `2026-12-26`.

Original 48-feature inventory kept unchanged for historical comparison. Additional subfeatures are tracked separately in Section 2.

Original 48-feature totals: **`41` VERIFIED WORKING**, **`2` PARTIALLY WORKING**, **`0` BROKEN**, **`3` BLOCKED FROM VERIFICATION**, **`2` NOT IMPLEMENTED** (`41 / 46 = 89.1%`, up from `87.0%` at `40/46` and original `73.9%` at `34/46`).

## 1. Original 48-Feature Matrix

| ID | Feature | Phase | Status | Delta vs Audit | Bug IDs | Evidence | Limitations |
| --- | --- | --- | --- | :---: | --- | --- | --- |
| `F-CORE-01` | Project Dashboard & Navigation | Core | **VERIFIED WORKING** | `PARTIAL -> VERIFIED` | `GB-QA-020` (fixed) | `final-qa-fix-01-verify` `10/10` viewport×theme; `e2e-phase06-dashboard` `5/5 PASS` | — |
| `F-CORE-02` | Project CRUD | Core | **VERIFIED WORKING** | — | — | `project-flow-regression-tests` `18/18`; `e2e-project-flow` `3/3 PASS` (`7/7` local) | Live WebContainer opt-in (`FLOW-WC-LIVE`) |
| `F-CORE-03` | File Explorer & Operations | Core | **VERIFIED WORKING** | — | — | `workspace-coordination-tests` `13/13`; Phase 04/07/11A E2E PASS | — |
| `F-CORE-04` | Monaco Editor & Local Workers | Core | **PARTIALLY WORKING** | — | `GB-QA-015`, `GB-QA-016` | `qa-followup-04` `5/5` + Scenario E offline (`pageErrors=0`) | Vendored `dompurify@3.4.17` upstream blocked; HTML `autoSurround: 'never'` mitigation active |
| `F-CORE-05` | Autosave, Concurrency & Reload Recovery | Core | **VERIFIED WORKING** | — | `GB-QA-017` (fixed) | `editor-persistence` `40/40`; `e2e-phase04-timeline` `5/5`; `e2e-phase11a` `9/9` | — |
| `F-CORE-06` | Workspace Layout & Restore | Core | **VERIFIED WORKING** | — | — | `e2e-phase07b` `4/4`; `e2e-phase06-dashboard` `5/5` | — |
| `F-CORE-07` | Static HTML/CSS/JS Preview & Popout | Core | **VERIFIED WORKING** | — | — | `e2e-project-flow` `FLOW-04` `3/3`; historical `e2e-phase05-responsive` `9/9` | — |
| `F-CORE-08` | Shared Preview Page | Core | **VERIFIED WORKING** | — | `GB-QA-004/005` (fixed) | Historical `qa-fix-02-verify.mjs` (mocked Redis) | Live Redis unverified |
| `F-CORE-09` | Backup & Restore | Core/0.5 | **VERIFIED WORKING** | — | — | `e2e-phase03-checkpoints` `5/5`; historical `backup-restore-tests` `40/40` | — |
| `F-CORE-10` | Unified Template Registry | MR-12..19 | **VERIFIED WORKING** | — | — | Historical `phase12-unified-template-registry` `7/7`, `framework-detection` `30/30` | Not every starter individually booted |
| `F-CORE-11` | Direct & Public GitHub Import | Ph 09–11 | **VERIFIED WORKING** | — | — | Historical `phase09` `8/8`, `phase10` `12/12`, `phase11` `10/10` | Live GitHub remote unverified |
| `F-CORE-12` | Local Git Engine & PR Service | Ph 4 | **VERIFIED WORKING** | — | — | Historical `local-git-tests` `14/14`, `git-remote-tests` `6/6` | Live remote PR unverified |
| `F-CORE-13` | Multi-Provider BYOK AI & Agent Engine | Ph 3A–3C | **BLOCKED FROM VERIFICATION** | — | — | Historical mock/unit suites (`161` assertions) | No authorized API keys |
| `F-CORE-14` | Auth / Supabase / Cloud Projects / Collections | Ph 2–3 | **BLOCKED FROM VERIFICATION** | — | — | Historical `auth-tests` `86/86`, guest collections `8/8` | No live Supabase credentials |
| `F-CORE-15` | Multi-Runtime Registry, Scanner, Supervisor | MR-00..06 | **VERIFIED WORKING** | — | — | Historical `mr00`..`mr06` (`47/47`) | — |
| `F-CORE-16` | Browser Compilers (AS, WABT, Clang) | MR-12 | **VERIFIED WORKING** | — | — | Historical `mr12-compiler-tests` `6/6` | Native WASM smoke blocked in headless env |
| `F-CORE-17` | Task Orchestration, PreviewRouter, Diagnostics | MR-13 | **VERIFIED WORKING** | — | — | Historical `mr13-orchestration-tests` `10/10` | — |
| `F-CORE-18` | Astro Marketing Site & Unified Routing | Ph 1 | **VERIFIED WORKING** | — | — | `audit-build-output` `15/15`; marketing audit `0` vulns; `FLOW-01` `3/3` | Live prod URL unverified |
| `F-CORE-19` | PWA Migration & COOP/COEP Headers | Ph 1 | **VERIFIED WORKING** | — | `GB-QA-008` (fixed) | `verify:deploy` `7` COOP/COEP rules; `e2e-phase03-checkpoints` `5/5`; historical `coep-resource` `12/12` | — |
| `F-CORE-20` | Live WebContainer Dev Server Multi-Project | Ph 1B–1H/07 | **BLOCKED FROM VERIFICATION** | — | — | `FLOW-WC-LIVE` logged `[BLOCKED / SKIPPED]` | Headless WebContainer boot timeout |
| `F-CORE-21` | Snippets, Sessions, Ext. Libs, Shortcuts (umbrella) | Core | **PARTIALLY WORKING** | `VERIFIED -> PARTIAL` | `GB-QA-021`, `GB-QA-022` | Reconciled against `F-CORE-21a`..`21d` below | `F-CORE-21c` and `F-CORE-21d` carry verified defects |
| `F-CORE-22` | Command Palette & Keyboard Shortcuts | Core | **VERIFIED WORKING** | — | — | `e2e-phase07b` Test 4; `e2e-phase11a` Check 8; real `Ctrl+Shift+E` / `Ctrl+Shift+P` | — |
| `F-CORE-23` | Theme System (Dark / Light Modern) | Core | **VERIFIED WORKING** | — | — | `final-qa-fix-01` `10/10` viewport×theme; `qa-fix-05` `3/3` (`36` matrix rows) | — |
| `F-CORE-24` | Deployment Config & Serverless APIs | Ph 1 | **VERIFIED WORKING** | — | — | `verify:deploy` PASS (`7/12` fns, `11` rewrites) | Live prod headers not probed |
| `F-P01-01` | Corrupt-Storage Resilience | Ph 01 | **VERIFIED WORKING** | — | — | Historical `e2e-code-history` `6/6` | — |
| `F-P01-02` | Search, Filter & Pagination Clamp | Ph 01 | **VERIFIED WORKING** | — | — | `qa-fix-05` `3/3`; historical `e2e-code-history` `6/6` | — |
| `F-P01-03` | Language Gate & Load Cancel | Ph 01 | **VERIFIED WORKING** | — | — | Historical `e2e-code-history` `6/6` | — |
| `F-P01-04` | Download Filename Normalization | Ph 01 | **VERIFIED WORKING** | — | — | Historical `code-history-tests` `11/11`; `e2e-code-history` `6/6` | — |
| `F-P01-05` | Code History AI Operations Tab | Ph 01 | **VERIFIED WORKING** | — | `GB-QA-006` (fixed) | `qa-fix-05` Scenario C `3/3`; historical `qa-followup-01` PASS | — |
| `F-P02-01` | Storage Persistence Request & Throttling | Ph 02 | **VERIFIED WORKING** | — | — | Historical `phase02-offline-safety` `10/10` | — |
| `F-P02-02` | Encrypted Backup Envelope | Ph 02 | **VERIFIED WORKING** | — | `GB-QA-011` (fixed) | `e2e-phase03-checkpoints` Check 2 PASS | — |
| `F-P02-03` | Offline Banner & Prompt-Mode PWA Updates | Ph 02 | **VERIFIED WORKING** | — | — | `e2e-phase03-checkpoints` Checks 3 & 4 PASS | — |
| `F-P02-04` | Compressed `z1.` Share Links & Secret Block | Ph 02 | **VERIFIED WORKING** | — | `GB-QA-009` (fixed) | Historical `qa-fix-02` Unit `GB-QA-009`; `e2e-phase02-offline` | External exports intercepted locally |
| `F-P03-01` | Project Time Machine / Checkpoints & Diff | Ph 03 | **VERIFIED WORKING** | — | — | `e2e-phase03-checkpoints` `5/5 PASS` | — |
| `F-P04-01` | Per-File Timeline & Single-File Restore | Ph 04 | **VERIFIED WORKING** | `PARTIAL -> VERIFIED` | `GB-QA-019` (fixed, test) | `phase04-timeline-tests` `5/5`; `e2e-phase04-timeline` `5/5 PASS` | — |
| `F-P05-01` | Multi-Device Responsive Live Preview | Ph 05 | **VERIFIED WORKING** | — | — | Historical `phase05-responsive` `4/4`; `e2e-phase05-responsive` `9/9` | — |
| `F-P06-01` | Syntax-Aware AST Code Rewrite | Ph 06 | **VERIFIED WORKING** | — | — | Historical `phase06-syntax-path` `4/4`; `e2e-phase06-syntax` `6/6` | — |
| `F-P06-02` | Shared Workspace Path Normalization | Ph 06 | **VERIFIED WORKING** | — | — | Historical `phase06-syntax-path` `4/4` | — |
| `F-P07-01` | Multi-Project Tabs, Scoped URIs & Restore | Ph 07 | **VERIFIED WORKING** | — | — | `e2e-phase07-multi-project` PASS; `e2e-phase07b` `4/4` | — |
| `F-P07-02` | Cross-Project Search, Copy, Env/Creds, Close All | Ph 07B/C | **VERIFIED WORKING** | — | `GB-QA-007` (fixed) | `e2e-phase07c` `5/5`; `qa-followup-04` `5/5` | — |
| `F-P07-03` | Shortcut Collision Resolution (`Ctrl+Shift+E`) | Ph 07B | **VERIFIED WORKING** | — | — | `e2e-phase07b` Test 4 PASS | — |
| `F-P08-01` | Website Quality Auditor & Rendered DOM Bridge | Ph 08 | **VERIFIED WORKING** | — | `GB-QA-012` (fixed) | Historical `phase08-audit` `5/5`; `e2e-phase08-audit` `4/4` | External link check disabled by design |
| `F-P09-01` | Local Database Studio (SQLite/PGlite/DuckDB) | Ph 09 | **VERIFIED WORKING** | — | `GB-QA-002/003/010` (fixed) | Historical `phase09` `9/9`, DuckDB `6/6`, SQLite `5/5` | Issue `#63` engine-level read-only pending |
| `F-P10-01` | Visual Source Editing & Live Element Inspector | Ph 10 | **VERIFIED WORKING** | — | — | `e2e-phase11a` Checks 6 & 7; historical `e2e-phase10` `9/9` | Static HTML/CSS only |
| `F-P11A-01` | Storage Footprint Explorer & Safe Cache Cleanup | Ph 11A | **VERIFIED WORKING** | — | — | `e2e-phase11a` Checks 3 & 4; `qa-fix-05` Scenario D `3/3` | — |
| `F-P11A-02` | Offline Readiness Checker & Prepare for Offline | Ph 11A | **VERIFIED WORKING** | — | `GB-QA-001/017/018` (fixed) | `e2e-phase11a` `9/9`; `qa-followup-04` Scenario E (`pageErrors=0`) | Reload required after reconnect if cold offline |
| `F-P11B-01` | Disposable Guest Session (`#91`) | Ph 11B | **NOT IMPLEMENTED** | — | — | Zero symbols in `src/` | Planned roadmap |
| `F-P11B-02` | Browser Storage State Lab (`#69`) | Ph 11B | **NOT IMPLEMENTED** | — | — | Zero symbols in `src/` | Planned roadmap |

## 2. Additional Subfeatures (Tracked Separately — Excluded from 48 Denominator)

| ID | Subfeature | Status | Delta vs Audit | Bug IDs | Evidence & Notes |
| --- | --- | --- | :---: | --- | --- |
| `F-CORE-21a` | Personal Code Snippet Manager (`SnippetManagerModal`) | **VERIFIED WORKING** | — | — | `qa-followup-03a` Unit 1–4 + Scenarios A–E PASS (incl. cold offline) |
| `F-CORE-21b` | Legacy Console `SessionManager.tsx` | **NOT APPLICABLE / OBSOLETE** | — | — | Zero imports; absent from `dist/app/assets` |
| `F-CORE-21c` | External Library Manager (`ExternalLibraryManager.tsx`) | **PARTIALLY WORKING** | `NOT RUN -> PARTIAL` | `GB-QA-021` | `final-qa-fix-01-verify --only-de` `3/3`; dark-mode contrast defect, narrow URL column, no `localStorage` persistence, duplicate custom URLs allowed, no `Escape`/dialog ARIA, legacy views only, literal `\\n` |
| `F-CORE-21d` | Keyboard Shortcuts Help (`KeyboardShortcutsHelp.tsx`) | **PARTIALLY WORKING** | `NOT RUN -> PARTIAL` | `GB-QA-022` | `final-qa-fix-01-verify --only-de` `3/3`; missing `role="dialog"` / close `aria-label`, displays stale Standard-Editor bindings (`Ctrl+K`, `Ctrl+Shift+E` Export, `Ctrl+Shift+X`, `Ctrl+Shift+F`) |
| `F-ADD-01` | Optional JS/TS Offline Worker Prep (`optional-ts-worker`) | **VERIFIED WORKING** | — | — | `offline-editor-manifest.json` optional `['/app/assets/ts.worker-EvVGIxej.js']`; `qa-followup-04` Scenario E PASS |

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import JSZip from 'jszip';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'GB_Coder_Complete_Feature_Audit');
const TR = path.join(OUT, 'evidence', 'test-results');

const readJson = (p, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
};

const unitSum = readJson(path.join(TR, 'existing-unit-summary.json'), { total: 0, passed: 0, failed: 0, timeout: 0, results: [] });
const e2eSum = readJson(path.join(TR, 'existing-e2e-summary.json'), { total: 0, passed: 0, failed: 0, timeout: 0, results: [] });
const coreRes = readJson(path.join(TR, 'custom-browser-core.json'), { results: [] });
const remRt = readJson(path.join(OUT, 'evidence', 'runtime-outputs', 'remaining-runtimes-summary.json'), { total: 0, passed: 0, failed: 0, timeout: 0, results: [] });
const secScan = readJson(path.join(TR, 'static-security-scan.json'), {});
const auditRoot = readJson(path.join(TR, 'npm-audit-root.utf8.json'), {});
const auditRootProd = readJson(path.join(TR, 'npm-audit-root-prod.utf8.json'), {});
const auditMkt = readJson(path.join(TR, 'npm-audit-marketing.utf8.json'), {});
const auditStd = readJson(path.join(TR, 'npm-audit-standalone.utf8.json'), {});
const auditSrv = readJson(path.join(TR, 'npm-audit-server.utf8.json'), {});
const xBrowser = readJson(path.join(TR, 'cross-browser-matrix.json'), { results: [] });

const csvEsc = (v) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (headers, rows) => [headers.map(csvEsc).join(','), ...rows.map((r) => headers.map((h) => csvEsc(r[h])).join(','))].join('\n') + '\n';

const DATE = '2026-12-22';
const BRANCH = 'main';
const HEAD_COMMIT = 'b81ca588047d0b567e450d6f9b2cc2d56e33be35';
const PROD_COMMIT = 'b81ca588047d0b567e450d6f9b2cc2d56e33be35';

// ── 1. FEATURE INVENTORY (78 discovered features across all categories) ────
const FEATURES = [
  // Application Startup & Routing
  ['F-001','Application startup','Marketing root route (/)','Yes','Implemented','PASS','N/A','MKT-01','Astro 7.5.2 static marketing page renders HTTP 200 with canonical metadata and CTA to /app/projects.','marketing-home-1440.png'],
  ['F-002','Application startup','IDE entry route (/app/ & /app/projects)','Yes','Implemented','PASS','N/A','APP-01','Renders dashboard in 2942ms cold load with COOP/COEP, SharedArrayBuffer, 12 requests, 0 eager WASM boots.','dashboard-home-1440.png'],
  ['F-003','Application startup','Unified IDE route (/app/ide & /ide)','Yes','Implemented','PASS','N/A','APP-02','Loads VS Code workbench cleanly with COOP/COEP isolation.','ide-workspace-1440.png'],
  ['F-004','Application startup','SPA subroutes (/collections, /templates, /settings, /docs, /account, /projects/new)','Yes','Implemented','PASS','N/A','APP-02','All subroutes resolve and render expected UI without errors.','custom-browser-core.json'],
  ['F-005','Application startup','Direct GitHub routes (/github & /github/owner/repo)','Yes','Implemented','PASS','N/A','APP-02','Route parsing, validation, and COOP/COEP headers active on local and prod.','prod-headers-check.jsonl'],
  ['F-006','Application startup','Missing JS asset 404 handling','Yes','Implemented','PASS','N/A','PROD-HEADERS','/app/assets/definitely-missing-chunk-xyz.js returns HTTP 404, not HTTP 200 SPA fallback.','prod-headers-check.jsonl'],
  ['F-007','Application startup','Invalid project/app route recovery','Yes','Implemented','PASS','N/A','APP-02','Shows safe recovery screen or redirects cleanly without crash.','custom-browser-core.json'],
  ['F-008','Application startup','Legacy mobile QR preview (/mpreview/:id)','Yes','Disabled intentionally','PLACEHOLDER','P2','BUG-004','Advertised on marketing site but /app/ explicitly displays "Legacy Mobile Preview Retired".','src/App.tsx:2848'],
  // Dashboard
  ['F-009','Dashboard','Create blank project via New Project modal','Yes','Implemented','PASS','N/A','DASH-01','Creates IndexedDB project and opens /app/projects/:id/ide.','ide-workspace-1440.png'],
  ['F-010','Dashboard','Project list, search, filter, sort & empty state','Yes','Implemented','PASS','N/A','DASH-01','Empty state and dashboard controls render and behave cleanly.','dashboard-home-1440.png'],
  ['F-011','Dashboard','Project persistence & metadata sync','Yes','Implemented','PASS','N/A','STO-01','Project records and file contents persist in gb-coder-projects-db IndexedDB.','e2e-editor-persistence.mjs'],
  ['F-012','Dashboard','Project collections (local & public share schema)','Yes','Implemented','PASS','N/A','UNIT','phase07-collections-tests.mjs passed; server sanitization SQL verified.','run-unit-scripts_phase07-collections-tests_mjs.log'],
  ['F-013','Dashboard','Backup & restore encrypted archives','Yes','Implemented','PASS','N/A','E2E','backup-restore-tests.mjs and e2e-backup-restore.mjs passed.','run-e2e-scripts_e2e-backup-restore_mjs.log'],
  // Monaco Editor
  ['F-014','Monaco editor','Editor init, keyboard edit, undo/redo','Yes','Implemented','PASS','N/A','MON-01','Real keyboard insert, Ctrl+Z undo, Ctrl+Y redo verified on HTML model.','custom-browser-core.json'],
  ['F-015','Monaco editor','Find/replace widget (Ctrl+F)','Yes','Implemented','PASS','N/A','MON-01','Find widget opens on Ctrl+F and closes on Escape.','custom-browser-core.json'],
  ['F-016','Monaco editor','Same-origin Monaco Web Workers (HTML/CSS/JS/TS/JSON)','Yes','Implemented','PASS','N/A','E2E','All 15 tests in monaco-worker-tests.mjs passed with zero main-thread fallback warnings.','run-e2e-scripts_monaco-worker-tests_mjs.log'],
  ['F-017','Monaco editor','Large file responsiveness (5,000 lines)','Yes','Implemented','PASS','N/A','MON-02','5,000-line model update completed in 14ms.','custom-browser-core.json'],
  ['F-018','Monaco editor','Unicode content & multi-model tab persistence','Yes','Implemented','PASS','N/A','STO-01','Japanese/Arabic Unicode persisted across full browser reload.','custom-browser-core.json'],
  ['F-019','Monaco editor','Split editor panes side-by-side','Yes','Implemented','PASS','N/A','E2E','Scenarios 17-18 in e2e-phase2-workbench.mjs passed.','run-e2e-scripts_e2e-phase2-workbench_mjs.log'],
  ['F-020','Monaco editor','TypeScript compiler options & IntelliSense APIs','Yes','Implemented','PASS','N/A','E2E','typescriptDefaults, javascriptDefaults, completion & inline providers verified.','run-e2e-scripts_monaco-worker-tests_mjs.log'],
  ['F-021','Monaco editor','AI inline completion (Copilot ghost text)','Yes','Implemented','FAIL','P1','BUG-001','api/ai/inline-completion.js:58 hardcodes retired model gemini-1.5-flash.','api/ai/inline-completion.js:58'],
  // File Management
  ['F-022','File management','Create, rename, delete files & folders','Yes','Implemented','PASS','N/A','UNIT','workspace-reliability-tests.mjs & project-file-integrity-tests.mjs passed; prior codex-file-operations-browser.json 9/9 passed.','reports/codex-file-operations-browser.json'],
  ['F-023','File management','Workspace path validation & traversal rejection','Yes','Implemented','PASS','N/A','UNIT','workspace-coordination-tests.mjs & verify-import-chunk-recovery.mjs test 09 passed.','run-unit-scripts_workspace-coordination-tests_mjs.log'],
  ['F-024','File management','Canonical VFS sync & multi-runtime concurrency locks','Yes','Implemented','PASS','N/A','E2E','mr05-browser-concurrency-smoke.mjs and mr05-shared-fs-concurrency-tests.mjs passed.','run-e2e-scripts_mr05-browser-concurrency-smoke_mjs.log'],
  ['F-025','File management','Workspace search across files','Yes','Implemented','PASS','N/A','E2E','Search view opened cleanly in e2e-phase2-workbench.mjs scenario 06.','run-e2e-scripts_e2e-phase2-workbench_mjs.log'],
  // Runtime Engines (17 registered)
  ['F-026','Runtime engines','WebContainer (1.6.4)','Yes','Experimental','PASS','N/A','MR-07','Lazy idle until authorized; booted and passed Vite TS, Hono, Fastify install/build/test/preview.','webcontainer-mr07.log'],
  ['F-027','Runtime engines','Pyodide (0.27.8)','Yes','Experimental','PASS','N/A','MR-08','CLI, WSGI, ASGI, numpy/pandas/scipy/matplotlib/sklearn/sympy/networkx/pytest passed; cancel+recover verified.','run-e2e-scripts_mr08-browser-python-smoke_mjs.log'],
  ['F-028','Runtime engines','PHP-WASM (3.1.68 / PHP 8.3.37)','Yes','Experimental','PASS','N/A','MR-09','CLI argv/stdin/cwd, POST /notes, GET /api/health all HTTP 200 in Chromium.','run-e2e-scripts_mr09-browser-php-wp-ruby-smoke_mjs.log'],
  ['F-029','Runtime engines','WordPress Playground (3.1.68 / WP 6.7)','Yes','Experimental','PASS','N/A','MR-09','Full WP 6.7 + SQLite boot, custom theme/plugin edit, snapshot SHA-256 export & restore passed.','run-e2e-scripts_mr09-browser-php-wp-ruby-smoke_mjs.log'],
  ['F-030','Runtime engines','Ruby.wasm (2.10.1 / Ruby 3.4.1)','Yes','Experimental','PASS','N/A','MR-09','Script, REPL cell, Rack handler, Minitest (fx04), cancel+recover passed.','run-e2e-scripts_mr09-browser-php-wp-ruby-smoke_mjs.log'],
  ['F-031','Runtime engines','jq WASM (3.0.0-jq-1.8.2)','Yes','Experimental','PASS','N/A','FX-05','sum=60, -r=gb, -cS sorted, syntax error exit=3, cancel+reset passed.','run-e2e-scripts_fx05-browser-smoke_mjs.log'],
  ['F-032','Runtime engines','Wasmer JS SDK (0.8.0)','Yes','Experimental','PASS','N/A','MR-10','WASI Preview 1 Hello WASI exit 0 (51ms); registry blocked; bad entry rejected; cancel verified.','run-e2e-scripts_mr10-browser-smoke_mjs.log'],
  ['F-033','Runtime engines','MicroPython WASM (1.29.0-6)','Yes','Experimental','PASS','N/A','MR-10','Script (13ms), REPL=42, VFS sync, numpy ImportError handled, cancel verified.','micropython.log'],
  ['F-034','Runtime engines','QuickJS WASM (0.32.0)','Yes','Experimental','PASS','N/A','MR-10','ES2023 SUM=42, NO_DOM=true, NO_NODE=true, ASYNC_OK, interrupt & VFS block verified.','quickjs.log'],
  ['F-035','Runtime engines','Wasmoon Lua 5.4 (1.16.0)','Yes','Experimental','PASS','N/A','MR-10','WASMOON=42:Lua 5.4:ok (9ms), REPL INTEROP_OK, cancel verified.','wasmoon.log'],
  ['F-036','Runtime engines','Fengari Lua 5.3 (0.1.4)','Yes','Experimental','PASS','N/A','MR-10','FENGARI=42:Lua 5.3:ok (573ms), REPL=42, cancel verified.','fengari.log'],
  ['F-037','Runtime engines','webR (0.6.1)','Yes','Experimental','PASS','N/A','MR-10','MEAN_Y=4, plotCount=1, out.csv artifact, REPL [1] 55, cancel verified.','webr.log'],
  ['F-038','Runtime engines','SWI-Prolog WASM (8.3.1)','Yes','Experimental','PASS','N/A','MR-10','Queries, DCG, local Pengines JSON envelope, cancel verified.','swi-prolog.log'],
  ['F-039','Runtime engines','.NET WASM / Blazor WASM (8.0.34)','Yes','Experimental','PASS','N/A','FX-02','SHA-256/384/512 byte verification, corruption rejection, real Blazor UI + Mono worker passed.','run-e2e-scripts_fx02-dotnet-browser-smoke_mjs.log'],
  ['F-040','Runtime engines','SQLite WASM (3.55.0-build1)','Yes','Experimental','PASS','N/A','MR-11','IndexedDB persistence, rollback, destructive SQL blocked, CSV/binary dump, inline edit (fx04) passed.','run-e2e-scripts_mr11-browser-db-smoke_mjs.log'],
  ['F-041','Runtime engines','PGlite PostgreSQL WASM (0.6.3)','Yes','Experimental','PASS','N/A','MR-11','IdbFs persistence, rollback, destructive SQL blocked, CRUD/inline edit (fx04) passed.','pglite.log'],
  ['F-042','Runtime engines','DuckDB-WASM (1.32.0)','Yes','Experimental','UNSTABLE','P2','BUG-006','Passed CRUD/rollback/snapshot in fx04-browser-smoke.mjs; failed in mr11-browser-db-smoke.mjs due to jsDelivr ERR_CONNECTION_TIMED_OUT.','duckdb.log'],
  // Compiler Toolchains (3)
  ['F-043','Runtime engines','AssemblyScript compiler (0.28.21)','Yes','Experimental','PASS','N/A','MR-12','Compiled .as to 113B .wasm, exported compute(21)=42, type error diagnostic verified.','run-e2e-scripts_mr12-browser-compiler-smoke_mjs.log'],
  ['F-044','Runtime engines','WABT WAT toolchain (1.0.39)','Yes','Experimental','PASS','N/A','MR-12','Compiled .wat to 54B valid .wasm, exportedResult=42, syntax error diag verified.','wabt.log'],
  ['F-045','Runtime engines','Clang/LLVM 22.1.8 WASM (@live-codes/clang-wasm 0.3.0)','Yes','Experimental','PASS','N/A','MR-12','C_SUM=42 (1905ms), CPP_SUM=42 (11496ms), undeclared identifier diagnostic verified.','clang.log'],
  // Database ORMs & Orchestration
  ['F-046','Runtime engines','Drizzle ORM (0.45.4) & Kysely (0.29.10) local drivers','Yes','Experimental','PASS','N/A','MR-11','DrizzleSqlite, DrizzlePg, Kysely SQLite & PG all passed in real Chromium.','orms.log'],
  ['F-047','Additional features','TaskOrchestrator topological wave runner','Yes','Implemented','PASS','N/A','MR-13','Waves seed->query->preview + parallel waves=2 (fx04) passed.','run-e2e-scripts_mr13-browser-orchestration-smoke_mjs.log'],
  ['F-048','Additional features','Deterministic runtime detection & ranking (no AI)','Yes','Implemented','PASS','N/A','UNIT','mr01, mr02, mr03, mr04 tests all passed deterministically without AI.','run-unit-scripts_mr03-runtime-resolver-tests_mjs.log'],
  ['F-049','Additional features','JS/TS Blob Web Worker step debugger','Yes','Implemented','PASS','N/A','FX-03','Breakpoints, stack, vars, watch, stepInto/Over/Out, continue, stop passed in Chromium.','run-e2e-scripts_fx03-browser-smoke_mjs.log'],
  ['F-050','Additional features','WASM runtime step debugging','No','Disabled intentionally','NOT SUPPORTED','N/A','DOC','Only diagnostics/stdout available; 8+ buttons properly disabled in OrchestrationPanel Debug tab.','mr15-cross-browser-smoke.mjs'],
  // Terminal & Live Preview
  ['F-051','Terminal','Local Workspace Operations shell (no runtime booted)','Yes','Implemented','PASS','N/A','FX-03','Honest labels, exit codes, REPL routing, interrupt passed; outdated assertion in webcontainer-lifecycle T10.','BUG-012'],
  ['F-052','Terminal','Multi-terminal tabs, split terminal, background survival','Yes','Implemented','PASS','N/A','E2E','Scenarios 12-16 in e2e-phase2-workbench.mjs passed.','run-e2e-scripts_e2e-phase2-workbench_mjs.log'],
  ['F-053','Live preview','Static HTML/CSS/JS live preview iframe','Yes','Implemented','PASS','N/A','DASH-01','Starter renders Welcome to GB Coder and live edit AUDIT_EDIT_OK renders immediately.','ide-workspace-1440.png'],
  ['F-054','Live preview','Multi-runtime PreviewRouter isolation','Yes','Implemented','PASS','N/A','MR-13','Cross-runtime preview routing verified; unverified origins blocked (404).','run-e2e-scripts_mr13-browser-orchestration-smoke_mjs.log'],
  ['F-055','Live preview','Detached live preview popout (/preview-popout)','Yes','Implemented','PASS','N/A','UNIT','open-in-new-tab-tests.mjs & preview-refresh-tests.mjs passed.','run-unit-scripts_open-in-new-tab-tests_mjs.log'],
  ['F-056','Live preview','Opaque preview iframe sandbox isolation','Yes','Implemented','PASS','N/A','FX-04','No allow-same-origin; host storage/network APIs blocked inside sandbox.','run-e2e-scripts_fx04-browser-smoke_mjs.log'],
  // GitHub, Import, Export
  ['F-057','GitHub integration','Public GitHub import & trust gating','Yes','Implemented','PASS','N/A','E2E','e2e-import-trust-gating.mjs passed; live repo youtube-video-downloader imported cleanly.','run-e2e-scripts_e2e-import-trust-gating_mjs.log'],
  ['F-058','GitHub integration','Empty GitHub repository import','Yes','Implemented','PASS','N/A','E2E','e2e-empty-repo-import.mjs passed (opens valid 0-file workspace).','run-e2e-scripts_e2e-empty-repo-import_mjs.log'],
  ['F-059','GitHub integration','Local isomorphic-git & remote Git service','Yes','Implemented','PASS','N/A','UNIT','local-git-tests.mjs & git-remote-tests.mjs passed.','run-unit-scripts_local-git-tests_mjs.log'],
  ['F-060','GitHub integration','Authenticated private GitHub write/PR flow','Yes','Implemented','BLOCKED','N/A','AUTH','Unit tests passed (phase11); live private write requires authorized GitHub OAuth credentials.','run-unit-scripts_phase11-authenticated-github-tests_mjs.log'],
  ['F-061','Project import','ZIP, folder, file & drag-drop import with bounds','Yes','Implemented','PASS','N/A','UNIT','Path traversal, symlinks, decompression limits verified in verify-import-chunk-recovery.mjs B/B2.','run-unit-scripts_verify-import-chunk-recovery_mjs.log'],
  ['F-062','Project export','Project ZIP export & share link round-trip','Yes','Implemented','PASS','N/A','FX-04','ZIP=1235B round-trip passed, secretBlocked=true; note POSIX file permissions claim is inaccurate (BUG-010).','run-e2e-scripts_fx04-browser-smoke_mjs.log'],
  ['F-063','Project export','Cloud short-link sharing (/preview/:id)','Yes','Implemented','BLOCKED','N/A','INFRA','Requires Upstash Redis credentials; local /preview/invalid1 returns 503.','run-e2e-scripts_fx04-browser-smoke_mjs.log'],
  // Templates
  ['F-064','Templates','Unified template registry (150 total: 8 bundled + 78 pinned remote + 64 websites)','Yes','Implemented','PASS','N/A','TPL-01','Catalog UI shows 112 active starters with honest Verified/Experimental/Limited badges; phase12-19 passed.','dashboard-templates-1440.png'],
  // Storage, PWA, Offline, Chunk Recovery
  ['F-065','Storage','IndexedDB & LocalStorage persistence across reload','Yes','Implemented','PASS','N/A','STO-01','4 IndexedDB databases created; edits & Unicode survived reload.','custom-browser-core.json'],
  ['F-066','Storage','Session Recovery Modal after autosave','Yes','Implemented','PARTIAL','P2','BUG-005','Falsely prompts "Session Recovered" on reload after IndexedDB already saved edits; Escape does not close.','panel-runtime-manager-1440.png'],
  ['F-067','PWA and offline','Service worker /app/ scope, manifest & offline shell reload','Yes','Implemented','PASS','N/A','FX-05','coldLoad=1479ms, 14 precache entries, offlineReload=55ms, scoped cache eviction verified.','run-e2e-scripts_fx05-browser-smoke_mjs.log'],
  ['F-068','PWA and offline','Stale-chunk recovery & unsaved-work guard','Yes','Implemented','PARTIAL','P2','BUG-008','e2e-stale-chunk-recovery.mjs passed; unit test 05c failed due to offline probe ordering in chunkRecovery.ts.','run-unit-scripts_verify-import-chunk-recovery_mjs.log'],
  // AI / BYOK / Auth / Security
  ['F-069','Additional features','BYOK multi-provider AI settings & key encryption','Yes','Implemented','PASS','N/A','UNIT','verify-byok-provider-system.mjs & verify-byok-security-gate.mjs passed.','run-unit-scripts_verify-byok-provider-system_mjs.log'],
  ['F-070','Additional features','Gemini provider testConnection() & model catalog','Yes','Implemented','FAIL','P1','BUG-002','geminiProvider.ts:277 hardcodes retired gemini-1.5-flash; catalog lists retired 1.5-flash/1.5-pro.','src/services/ai/providers/geminiProvider.ts:277'],
  ['F-071','Additional features','Vision-to-Code modal & API (consent + BYOK)','Yes','Implemented','PASS','N/A','FX-03','Consent gate, 401 check, abort, pending diff passed; live fx06 Gemini 3 Flash test passed before hang.','run-e2e-scripts_fx03-browser-smoke_mjs.log'],
  ['F-072','Authentication','Supabase Auth PKCE, guest mode & account menu','Yes','Implemented','PASS','N/A','UNIT','auth-tests.mjs & phase5-auth-unit-tests.mjs passed; live OAuth not interactively tested.','run-unit-scripts_auth-tests_mjs.log'],
  ['F-073','Security','Zero remote code execution / sandbox API removal','Yes','Implemented','PASS','N/A','PROD','/api/sandbox/execute returns 404 on prod; dev middleware returns 410; mr00 passed.','prod-headers-check.jsonl'],
  ['F-074','Security','Security headers (COOP/COEP/CSP/nosniff)','Yes','Implemented','PARTIAL','P2','BUG-007','Present on /app/*, /ide, /github/*; missing CSP and X-Content-Type-Options on marketing / and /api/*.','prod-headers-check.jsonl'],
  ['F-075','Security','Dependency supply-chain security (npm audit)','Yes','Implemented','FAIL','P1','BUG-003','Root, root-prod, and marketing have 4 HIGH advisories (astro->svgo->css-select->domutils<=4.0.2); standalone/server have 0.','npm-audit-root.utf8.json'],
  // UI / UX / A11y / Standalone / Marketing
  ['F-076','UI/UX','Command Palette (Ctrl+Shift+P), Activity Bar, Panels & Themes','Yes','Implemented','PASS','N/A','DEV-01','All core panels render, resize, and toggle; Command Palette opens/closes cleanly.','custom-browser-core.json'],
  ['F-077','Accessibility','Keyboard access, landmarks, button labels, native select ban','Yes','Implemented','PARTIAL','P2','BUG-009','75/75 buttons labeled, 0 native selects, proper landmarks; 2 unlabeled <input> elements found.','custom-browser-core.json'],
  ['F-078','Standalone editor','standalone/static-editor independent app & test suite','Yes','Implemented','PASS','N/A','STD','9/9 unit/integration tests passed; 0 npm audit vulnerabilities.','task-67'],
  ['F-079','Marketing website','Multi-locale Astro 7.5.2 site (EN/ES/FR/JA/ZH/etc.)','Yes','Implemented','PARTIAL','P2','BUG-010','13 routes HTTP 200, 0 broken images/links, mobile responsive; claims drift (QR preview, Vite v5.4, zero telemetry).','marketing-home-1440.png'],
  ['F-080','Browser compatibility','Chromium, Google Chrome, Microsoft Edge support','Yes','Implemented','PASS','N/A','XB','All 3 passed live production /app/ide with COOP/COEP, SAB, WASM, 0 page errors.','cross-browser-matrix.json'],
  ['F-081','Browser compatibility','Firefox & WebKit compatibility','Yes','Experimental','BLOCKED','N/A','PROXY','Blocked by sandbox host proxy 127.0.0.1:49846 (400 localhost, SEC_ERROR_UNKNOWN_ISSUER prod).','cross-browser-matrix.json'],
  ['F-082','Browser compatibility','Real macOS/iOS Safari','Yes','Unknown','NOT TESTED','N/A','ENV','Windows test host has no macOS/iOS Safari available.','N/A'],
];

const featureObjects = FEATURES.map((f) => ({
  featureId: f[0],
  category: f[1],
  featureName: f[2],
  advertisedSupport: f[3],
  implementationStatus: f[4],
  functionalStatus: f[5],
  severity: f[6],
  issueIds: f[7],
  actualBehavior: f[8],
  evidenceReference: f[9],
  testEnvironment: f[0] === 'F-080' || f[0] === 'F-074' ? 'Production + Local Dist' : 'Local Preview / Chromium',
  browser: f[0] === 'F-081' ? 'Firefox/WebKit' : f[0] === 'F-082' ? 'Safari' : 'Chromium',
  passedTests: f[5] === 'PASS' ? 1 : 0,
  failedTests: f[5] === 'FAIL' ? 1 : 0,
}));

// ── 2. RUNTIME MATRIX (17 engines + 3 compilers) ──────────────────────────
const RUNTIMES = [
  ['WebContainer','1.6.4','JS, TS, Node, Shell','PASS','PASS (Vite TS)','PASS (Hono/Fastify)','PASS (npm/build/test)','Yes (npm/yarn/pnpm)','Yes','Yes (xterm)','Yes','Yes (isolated origin)','PASS','Online-required','COOP/COEP + SAB required; no native Rust/C++ addons; StackBlitz commercial license review','N/A','PASS'],
  ['Pyodide','0.27.8','Python 3.12','PASS','PASS','PASS (WSGI/ASGI/pytest)','PASS (numpy/pandas/scipy/matplotlib/sklearn/sympy/networkx)','Lockfile-only (no PyPI)','Yes','No','No (preview HTML/plots)','No','PASS','After cache','No TCP sockets/torch/flask/django','N/A','PASS'],
  ['PHP-WASM','3.1.68 (PHP 8.3.37)','PHP','PASS','PASS','PASS (POST /notes, /api/health)','No (no Composer/MySQL)','No (vendor only)','Yes','No','Yes (HTML)','No','PASS','After cache','No cURL/MySQL/proc_open','N/A','PASS'],
  ['WordPress Playground','3.1.68 (WP 6.7)','PHP / WordPress','PASS','PASS','PASS (theme/plugin/SQLite snapshot)','Limited','No','Yes','No','Yes','No','PASS','After cache','Ephemeral credentials, no remote wp.org downloads','N/A','PASS'],
  ['Ruby.wasm','2.10.1 (Ruby 3.4.1)','Ruby','PASS','PASS','PASS (Rack, Minitest)','No native gems','No','Yes','No','Yes (HTML)','No','PASS','After cache','No Rails/Bundler/C gems','N/A','PASS'],
  ['jq WASM','3.0.0-jq-1.8.2','jq / JSON','PASS','PASS (sum=60, -r, -cS)','N/A','N/A','No','No','No','No','No','PASS','After cache','Single JSON doc only','N/A','PASS'],
  ['Wasmer JS SDK','0.8.0','WASI/WASIX .wasm','PASS','PASS (Hello WASI)','N/A','No','Blocked by CSP','Yes','Limited','No','No','PASS','After cache','Precompiled .wasm only; COOP/COEP required','N/A','PASS'],
  ['MicroPython WASM','1.29.0-6','MicroPython','PASS','PASS (13ms, REPL=42)','PASS (VFS sync)','No (subset only)','No','Yes','No','No','No','PASS','After cache','No numpy/CPython C modules','N/A','PASS'],
  ['QuickJS WASM','0.32.0','JavaScript ES2023','PASS','PASS (SUM=42, async)','PASS (NO_DOM/NO_NODE)','No','No','Yes','No','No','No','PASS','After cache','No host DOM/fetch/Node APIs','N/A','PASS'],
  ['Wasmoon','1.16.0','Lua 5.4','PASS','PASS (9ms, INTEROP_OK)','PASS','No','No','Yes','No','No','No','PASS','After cache','No native C Lua libs or Love2D','N/A','PASS'],
  ['Fengari','0.1.4','Lua 5.3 (pure JS)','PASS','PASS (573ms, REPL=42)','PASS','No','No','Yes','No','No','No','PASS','After cache','No Lua 5.4 syntax or Love2D','N/A','PASS'],
  ['webR','0.6.1','R','PASS','PASS (MEAN_Y=4, plot=1)','PASS (out.csv, REPL=55)','Curated only','webr-repo allowlist','Yes','No','Yes (plots)','No','PASS','After cache','No Shiny server; GPL review','N/A','PASS'],
  ['SWI-Prolog WASM','8.3.1','Prolog','PASS','PASS (queries)','PASS (DCG, local Pengines)','No remote Pengines','No','Yes','No','No','No','PASS','After cache','Local-only Pengines envelope','N/A','PASS'],
  ['.NET WASM / Blazor','8.0.34 verified','C# (precompiled)','PASS','PASS (Mono worker)','PASS (Blazor @bind/@onclick)','No Roslyn source compile','No','Yes','No','Yes (Blazor iframe)','No','PASS','Local bundle','Requires user-supplied published _framework/ bundle; FX-02 verified','N/A','PASS'],
  ['SQLite WASM','3.55.0-build1','SQL (SQLite)','PASS','PASS','PASS (tx rollback, FTS5, CSV, 32KB bin)','Drizzle/Kysely PASS','No','Yes','Limited','No','No','PASS','After cache','In-browser IDB persistence only','N/A','PASS'],
  ['PGlite','0.6.3','SQL (PostgreSQL)','PASS','PASS','PASS (IdbFs, tx rollback, CRUD)','Drizzle/Kysely PASS','No','Yes','Limited','No','No','PASS','After cache','Single connection, no TCP 5432','N/A','PASS'],
  ['DuckDB-WASM','1.32.0','SQL (DuckDB)','UNSTABLE','PASS (fx04)','PASS (CRUD/rollback/snap fx04)','No remote S3/HTTP Parquet','No','Yes','Limited','No','No','PASS','After cache','34MB CDN download; timed out in mr11 run on jsDelivr','BUG-006','UNSTABLE'],
  ['AssemblyScript (compiler)','0.28.21','AssemblyScript','PASS','PASS (113B .wasm, compute=42)','PASS (type error diag)','N/A','Bundled stdlib','Yes','No','No','No','PASS','After cache','Strict typed TS subset','N/A','PASS'],
  ['WABT (compiler)','1.0.39','WAT / WAST','PASS','PASS (54B .wasm, result=42)','PASS (syntax diag)','N/A','N/A','Yes','No','No','No','PASS','After cache','Low-level text format','N/A','PASS'],
  ['Clang/LLVM WASM (compiler)','0.3.0 / LLVM 22.1.8','C, C++20','PASS','PASS (C_SUM=42, CPP_SUM=42)','PASS (undeclared sym diag)','WASI sysroot','No Make/CMake','Yes','No','No','No','PASS','After cache','~29MB download; no POSIX sockets/fork','N/A','PASS'],
];

// ── 3. LANGUAGE MATRIX ────────────────────────────────────────────────────
const LANGUAGES = [
  ['HTML','Yes','PASS','PASS','PASS','PASS','N/A','PASS','Static iframe','After cache','PASS','N/A'],
  ['CSS','Yes','PASS','PASS','PASS','PASS','N/A','PASS','Static iframe','After cache','PASS','N/A'],
  ['JavaScript','Yes','PASS','PASS','PASS','PASS','N/A','PASS','WebContainer / QuickJS / Static','Online for WC / Cached QJS','PASS','N/A'],
  ['TypeScript','Yes','PASS','PASS','PASS','PASS','PASS (esbuild/tsc)','PASS','WebContainer / esbuild-wasm','Online for WC','PASS','N/A'],
  ['JSX / TSX','Yes','PASS','PASS','PASS','PASS','PASS (Vite/esbuild)','PASS','WebContainer','Online-required','PASS','N/A'],
  ['Python','Yes','PASS','Limited','Diagnostics','N/A','N/A','PASS','Pyodide 0.27.8 / MicroPython 1.29.0','After cache','PASS','N/A'],
  ['PHP','Yes','PASS','Limited','Diagnostics','N/A','N/A','PASS','PHP-WASM 8.3.37 / WP Playground','After cache','PASS','N/A'],
  ['Ruby','Yes','PASS','Limited','Diagnostics','N/A','N/A','PASS','Ruby.wasm 3.4.1','After cache','PASS','N/A'],
  ['Lua','Yes','PASS','Limited','Diagnostics','N/A','N/A','PASS','Wasmoon (5.4) / Fengari (5.3)','After cache','PASS','N/A'],
  ['R','Yes','PASS','Limited','Diagnostics','N/A','N/A','PASS','webR 0.6.1','After cache','PASS','N/A'],
  ['Prolog','Yes','PASS','Limited','Diagnostics','N/A','N/A','PASS','SWI-Prolog WASM 8.3.1','After cache','PASS','N/A'],
  ['SQL','Yes','PASS','Keyword/Schema','Diagnostics','FormatSQL','N/A','PARTIAL (DuckDB CDN flake)','SQLite/PGlite/DuckDB','After cache','PARTIAL','BUG-006'],
  ['JSON / jq','Yes','PASS','PASS','PASS','PASS','N/A','PASS','jq-wasm 1.8.2','After cache','PASS','N/A'],
  ['C','Yes','PASS','Limited','Diagnostics','N/A','PASS (Clang 22)','PASS (WASI)','@live-codes/clang-wasm','After cache','PASS','N/A'],
  ['C++','Yes','PASS','Limited','Diagnostics','N/A','PASS (Clang 22)','PASS (WASI)','@live-codes/clang-wasm','After cache','PASS','N/A'],
  ['AssemblyScript','Yes','PASS','Limited','Diagnostics','N/A','PASS (asc 0.28.21)','PASS (.wasm)','assemblyscript','After cache','PASS','N/A'],
  ['WAT','Yes','PASS','Limited','Diagnostics','N/A','PASS (wabt 1.0.39)','PASS (.wasm)','wabt','After cache','PASS','N/A'],
  ['C# (.NET)','Precompiled only','PASS','Limited','No','N/A','NOT SUPPORTED','PASS (precompiled _framework/)','dotnet-wasm 8.0.34','Local bundle','PARTIAL','N/A'],
  ['Rust / Go / TinyGo / Zig / Swift / Kotlin / Dart','Precompiled only','Syntax/Editor','Limited','No','N/A','NOT SUPPORTED','Precompiled WASI only','wasmer-js','After cache','NOT SUPPORTED','N/A'],
  ['Java','No (blocked)','Syntax/Editor','Limited','No','N/A','NOT SUPPORTED','NOT SUPPORTED','None (CheerpJ licensing)','N/A','NOT SUPPORTED','N/A'],
  ['Objective-C / COBOL / Fortran','No','Syntax-only','No','No','N/A','NOT SUPPORTED','NOT SUPPORTED','None','N/A','NOT SUPPORTED','N/A'],
  ['F# / VB.NET','Precompiled only','Syntax-only','No','No','N/A','NOT SUPPORTED','Precompiled bundle only','dotnet-wasm','Local bundle','NOT SUPPORTED','N/A'],
];

// ── 4. FRAMEWORK MATRIX ───────────────────────────────────────────────────
const FRAMEWORKS = [
  ['Vite + TypeScript','latest','Yes','PASS','PASS','PASS (MR-07 live)','PASS','PASS','PASS','PASS','PASS','This audit (MR-07)'],
  ['Hono','4.x','Yes','PASS','PASS','PASS (MR-07 live)','PASS','PASS','N/A','PASS','PASS','This audit (MR-07)'],
  ['Fastify','5.x','Yes','PASS','PASS','PASS (MR-07 live)','PASS','PASS','N/A','PASS','PASS','This audit (MR-07)'],
  ['React (Vite)','18.3/19.0','Yes','PASS','PASS','PASS (historical MR-14)','PASS','PASS','PASS','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['Vue (Vite)','3.5.x','Yes','PASS','PASS','PASS (historical MR-14)','PASS','PASS','PASS','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['Express','4.21/5.x','Yes','PASS','PASS','PASS (historical MR-14)','PASS','PASS','N/A','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['Koa','2.15/3.x','Yes','PASS','PASS','PASS (historical MR-14)','PASS','PASS','N/A','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['Preact','10.25/11.x','Experimental','PASS','PASS','PASS (historical MR-14)','PASS','PASS','PASS','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['SolidJS','1.9.x','Experimental','PASS','PASS','PASS (historical MR-14)','PASS','PASS','PASS','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['Svelte','5.x','Experimental','PASS','PASS','PASS (historical MR-14)','PASS','PASS','PASS','PASS','PASS','reports/mr14-js-frameworks-browser.json'],
  ['NestJS','11.x','Experimental','PASS','PASS','PASS (historical MR-14)','N/A','node-check','N/A','PASS','PARTIAL','reports/mr14-js-frameworks-browser.json'],
  ['Remix / React Router','7.x/2.x','Experimental','PASS','PASS','PASS (historical MR-14)','N/A','pkg-check','N/A','PASS','PARTIAL','reports/mr14-js-frameworks-browser.json'],
  ['Astro (WebContainer)','5.4.2 pinned','Experimental','PASS','PASS','PASS (historical MR-14)','PASS','build','N/A','N/A','PARTIAL','Pinned 5.4.2 for Node 22.22.3'],
  ['Next.js','16.4.x','Experimental','PASS','PASS','TIMEOUT 60s (MR-14)','N/A','Webpack+WASM','N/A','PASS','UNSTABLE','mr14 timeout; mr15-1 doc verified'],
  ['Nuxt','3.15/4.x','Experimental','PASS','PASS','TIMEOUT 60s (MR-14)','N/A','N/A','N/A','N/A','UNSTABLE','reports/mr14-js-frameworks-browser.json'],
  ['SvelteKit','2.x','Experimental','PASS','PASS','FAIL exit=1 (MR-14)','N/A','N/A','N/A','N/A','FAIL','reports/mr14-js-frameworks-browser.json'],
  ['Angular','22.2.4','Experimental','PASS','PASS','INTERRUPTED (MR-14)','N/A','N/A','N/A','N/A','BLOCKED','Host sleep during MR-14'],
  ['Gatsby','5.x','Limited','PASS','PASS','BLOCKED (native sharp/lmdb)','N/A','N/A','N/A','N/A','NOT SUPPORTED','Native addons unsupported'],
  ['WordPress','6.7','Experimental','PASS','PASS','PASS (MR-09 live)','N/A (WP Playground)','PASS','N/A','N/A','PASS','This audit (MR-09)'],
  ['Blazor WebAssembly','8.0.34','Precompiled','PASS','PASS','PASS (FX-02 live)','N/A (iframe)','PASS','N/A','N/A','PASS','This audit (FX-02)'],
  ['Python WSGI / ASGI / pytest','Pyodide 0.27.8','Experimental','PASS','PASS','PASS (MR-08 live)','N/A','PASS','N/A','N/A','PASS','This audit (MR-08)'],
  ['Flask / FastAPI / Django','N/A','Limited/Unsupported','N/A','PASS','NOT SUPPORTED','N/A','N/A','N/A','N/A','NOT SUPPORTED','Not in Pyodide lockfile / TCP sockets'],
  ['Laravel / Rails / Hanami','N/A','Unsupported','N/A','PASS','NOT SUPPORTED','N/A','N/A','N/A','N/A','NOT SUPPORTED','Native extensions / sockets / forks'],
];

// ── 5. BUGS (19 confirmed) ────────────────────────────────────────────────
const BUGS = [
  { id: 'BUG-001', title: 'Inline AI completion endpoint hardcodes retired gemini-1.5-flash model', severity: 'P1', category: 'AI / Copilot', affected: 'api/ai/inline-completion.js', status: 'Confirmed', env: 'Serverless API', rootCause: 'Verified: line 58 sets const MODEL = "gemini-1.5-flash", which Gemini API retired (acknowledged in api/vision-to-code.js:43).', files: ['api/ai/inline-completion.js:58'], repro: 'Call POST /api/ai/inline-completion with a valid BYOK Gemini API key; upstream receives retired model ID.', fix: 'Update MODEL to a live Gemini Flash model (e.g., gemini-3-flash-preview or env-configurable default) matching api/vision-to-code.js.', complexity: 'Small', phase: 'B' },
  { id: 'BUG-002', title: 'Gemini provider testConnection() and model catalog reference retired gemini-1.5-flash/pro', severity: 'P1', category: 'AI / BYOK', affected: 'GeminiProvider', status: 'Confirmed', env: 'Browser client', rootCause: 'Verified: src/services/ai/providers/geminiProvider.ts:277 calls getGenerativeModel({ model: "gemini-1.5-flash" }); providerCatalog.ts:101,111 and geminiProvider.ts:41,50 list retired models.', files: ['src/services/ai/providers/geminiProvider.ts','src/services/ai/providerCatalog.ts'], repro: 'Enter a valid Gemini key in BYOK settings and click Test Connection.', fix: 'Replace retired model IDs with live Gemini API models and keep testConnection() aligned with provider default.', complexity: 'Small', phase: 'B' },
  { id: 'BUG-003', title: '4 HIGH transitive dependency advisories in root, root-prod, and apps/marketing', severity: 'P1', category: 'Security / Dependencies', affected: 'astro -> svgo -> css-select -> domutils <= 4.0.2', status: 'Confirmed', env: 'npm audit (2026-12-22)', rootCause: 'Verified: domutils <= 4.0.2 carries 2 high (GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr) and 4 moderate DoS advisories. Build-time marketing dependency only; zero browser-bundle exposure. Do NOT run npm audit fix --force (downgrades astro to 5.15.9).', files: ['package-lock.json','apps/marketing/package-lock.json'], repro: 'Run npm audit in repo root and apps/marketing.', fix: 'Track upstream astro/svgo/css-select releases that upgrade domutils > 4.0.2 and apply targeted lockfile overrides only after regression test.', complexity: 'Medium', phase: 'A' },
  { id: 'BUG-004', title: 'Marketing site advertises QR Mobile Preview while /app/ retired it', severity: 'P2', category: 'Marketing vs Implementation', affected: 'Mobile Preview QR (/mpreview/:id)', status: 'Confirmed', env: 'Production & Local', rootCause: 'Verified: apps/marketing/src/i18n/features.ts advertises "Mobile preview QR code for instant real-device responsive verification"; src/App.tsx:2848-2872 renders "Legacy Mobile Preview Retired".', files: ['apps/marketing/src/i18n/features.ts','src/App.tsx:2848'], repro: 'Open /features and compare against visiting /app/mpreview/abc12345 or /mpreview/abc12345.', fix: 'Either remove/update marketing claims across locales or re-introduce a scoped QR live preview flow in /app/.', complexity: 'Small', phase: 'C' },
  { id: 'BUG-005', title: 'False-positive Session Recovered modal after IndexedDB save; Escape does not dismiss', severity: 'P2', category: 'Storage / UX', affected: 'SessionRecoveryModal', status: 'Confirmed', env: 'Chromium (local preview)', rootCause: 'Verified visually in panel-runtime-manager-1440.png and ide-390x844.png: after waiting 1800ms post-edit and reloading, AUDIT_EDIT_OK was already persisted and rendered in preview, yet SessionRecoveryModal blocked the UI and ignored Escape.', files: ['src/App.tsx:513-530','src/components/SessionRecoveryModal.tsx'], repro: 'Create project, edit index.html, wait 1.8s for autosave, reload page, press Escape.', fix: 'Clear snapshotService autosave slot on successful IndexedDB flush and bind Escape key to dismiss without data loss.', complexity: 'Small', phase: 'C' },
  { id: 'BUG-006', title: 'DuckDB-WASM (and all WASM runtimes) lack local fallback when jsDelivr times out', severity: 'P2', category: 'Runtime Reliability / Offline', affected: 'DuckDB-WASM 1.32.0 & CDN-loaded runtimes', status: 'Confirmed', env: 'Chromium (mr11-browser-db-smoke.mjs)', rootCause: 'Verified: mr11-browser-db-smoke.mjs --engine=duckdb exited 1 with net::ERR_CONNECTION_TIMED_OUT loading https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm (while fx04 succeeded earlier).', files: ['src/services/database/manifest.ts','src/services/nativeRuntime/mr10Manifest.ts'], repro: 'Run node scripts/mr11-browser-db-smoke.mjs --engine=duckdb under slow/flaky CDN conditions.', fix: 'Add secondary CDN mirror fallback, retry-with-backoff, and clearer user-facing offline/timeout recovery messaging.', complexity: 'Medium', phase: 'C' },
  { id: 'BUG-007', title: 'Missing CSP and X-Content-Type-Options headers on marketing root / and /api/*', severity: 'P2', category: 'Security Headers', affected: 'https://code.ladestack.in/ and /api/*', status: 'Confirmed', env: 'Live Production', rootCause: 'Verified via prod-headers-check.jsonl: /app/*, /ide, /github/* emit COOP/COEP/CSP/nosniff, but / and /api/health omit CSP and X-Content-Type-Options.', files: ['vercel.json'], repro: 'Inspect response headers from GET https://code.ladestack.in/ and GET https://code.ladestack.in/api/health.', fix: 'Add baseline security headers (X-Content-Type-Options: nosniff, Referrer-Policy, Permissions-Policy, CSP) for /(.*) without forcing COEP on marketing assets.', complexity: 'Small', phase: 'C' },
  { id: 'BUG-008', title: 'chunkRecovery offline probe runs before recovery guards and reports wrong error code', severity: 'P2', category: 'PWA / Chunk Recovery', affected: 'src/utils/chunkRecovery.ts', status: 'Confirmed', env: 'Node unit test & runtime', rootCause: 'Verified: purgeAndReload() checks isOriginReachable() (relative fetch "/app/index.html") before runRecoveryGuards(), returning CHUNK_LOAD_BLOCKED_UNSAVED with "You are currently offline.", failing verify-import-chunk-recovery.mjs test 05c.', files: ['src/utils/chunkRecovery.ts:232-260','scripts/verify-import-chunk-recovery.mjs:167'], repro: 'Run node scripts/verify-import-chunk-recovery.mjs.', fix: 'Use distinct error code (e.g. CHUNK_LOAD_OFFLINE) for offline probe failure and run/mock probe cleanly in unit tests.', complexity: 'Small', phase: 'C' },
  { id: 'BUG-009', title: '2 unlabeled <input> elements inside unified IDE DOM', severity: 'P2', category: 'Accessibility', affected: 'IDE Explorer / Workbench inputs', status: 'Confirmed', env: 'Chromium (1440x900)', rootCause: 'Verified via A11Y-01 DOM scan: 75/75 buttons labeled, 0 native selects, but 2 of 5 inputs lacked aria-label, aria-labelledby, associated <label>, or placeholder.', files: ['src/components/vscode/FileTreeView.tsx'], repro: 'Open IDE project and inspect <input> elements with no label/aria-label.', fix: 'Add aria-label to hidden file/folder upload inputs and any unlabeled inputs.', complexity: 'Small', phase: 'C' },
  { id: 'BUG-010', title: 'Documentation and marketing claims drift (Vite v5.4, zero telemetry, ZIP permissions, debugger docs)', severity: 'P2', category: 'Docs / Marketing Accuracy', affected: 'README.md, marketing, docs/RUNTIME_GUIDE.md', status: 'Confirmed', env: 'Repo inspection', rootCause: 'Verified: README.md & marketing homepage show Vite v5.4 (actual vite ^7.3.8); features.ts claims zero telemetry (consent-gated Vercel Analytics + GA4 exist) & ZIP file permissions; docs/RUNTIME_GUIDE.md says step debugging is disabled though fx-04 added JS/TS jsDebugAdapter.ts.', files: ['README.md','apps/marketing/src/i18n/features.ts','docs/RUNTIME_GUIDE.md'], repro: 'Compare README.md, /features, and docs/RUNTIME_GUIDE.md against package.json and src/.', fix: 'Reconcile version numbers, telemetry disclosure, ZIP limitations, and JS/TS debugger docs across all locales.', complexity: 'Small', phase: 'D' },
  { id: 'BUG-011', title: 'verify-deploy-config.mjs --verify-release checks pre-marketing / layout', severity: 'P3', category: 'Test Infrastructure', affected: 'scripts/verify-deploy-config.mjs', status: 'Confirmed', env: 'Repo script', rootCause: 'Verified: lines 331, 355, 382 check /, /assets/index-*.js, and root /sw.js instead of /app/.', files: ['scripts/verify-deploy-config.mjs:331'], repro: 'Inspect or run node scripts/verify-deploy-config.mjs --verify-release.', fix: 'Update --verify-release paths to /app/, /app/assets/index-*.js, and /app/sw.js.', complexity: 'Small', phase: 'E' },
  { id: 'BUG-012', title: 'webcontainer-lifecycle-hardening-tests.mjs T10 fails on renamed help banner', severity: 'P3', category: 'Test Infrastructure', affected: 'scripts/webcontainer-lifecycle-hardening-tests.mjs', status: 'Confirmed', env: 'Node test', rootCause: 'Verified: expects "Cheat Sheet" or "GB Coder Terminal", while src/services/localShell.ts:134 prints "GB Coder Workspace Operations (No Runtime Booted)".', files: ['scripts/webcontainer-lifecycle-hardening-tests.mjs:294'], repro: 'Run node scripts/webcontainer-lifecycle-hardening-tests.mjs.', fix: 'Update T10 assertion to match intentional Workspace Operations help heading.', complexity: 'Small', phase: 'E' },
  { id: 'BUG-013', title: 'fx06-tests.mjs passes 4/4 tests then hangs past 60s timeout', severity: 'P3', category: 'Test Infrastructure', affected: 'scripts/fx06-tests.mjs', status: 'Confirmed', env: 'Node test', rootCause: 'Verified: printed "FX-06 Unit/Live Summary: 4 passed, 0 failed" then stayed alive (likely HTTP keep-alive socket/handle).', files: ['scripts/fx06-tests.mjs'], repro: 'Run node scripts/fx06-tests.mjs.', fix: 'Close open handles or explicitly exit after summary.', complexity: 'Small', phase: 'E' },
  { id: 'BUG-014', title: 'e2e-phase08-webcontainer-smoke.mjs assumes auto-boot (violates lazy-boot policy)', severity: 'P3', category: 'Test Infrastructure', affected: 'scripts/e2e-phase08-webcontainer-smoke.mjs', status: 'Confirmed', env: 'Chromium E2E', rootCause: 'Verified: historical issue #2 still present — __GBCODER_WEBCONTAINER_INSTANCE__ is undefined because zero-unauthorized-boot keeps runtime idle until explicit click.', files: ['scripts/e2e-phase08-webcontainer-smoke.mjs:245'], repro: 'Run node scripts/e2e-phase08-webcontainer-smoke.mjs.', fix: 'Update script to click Start WebContainer / authorize runtime trust before inspecting WebContainer instance.', complexity: 'Small', phase: 'E' },
  { id: 'BUG-015', title: 'e2e-workspace-app.mjs times out on removed [data-testid="nav-home"] selector', severity: 'P3', category: 'Test Infrastructure', affected: 'scripts/e2e-workspace-app.mjs', status: 'Confirmed', env: 'Chromium E2E', rootCause: 'Verified: S1 & S2a wait for removed [data-testid="nav-home"]; S6 checks [data-testid="vscode-file-tree"] without opening Explorer.', files: ['scripts/e2e-workspace-app.mjs'], repro: 'Run node scripts/e2e-workspace-app.mjs.', fix: 'Update selectors to match current unified workbench DOM and explicitly switch to Explorer before S6.', complexity: 'Medium', phase: 'E' },
  { id: 'BUG-016', title: 'e2e-phase2-workbench.mjs dirty-dot assertion races with 1200ms autosave', severity: 'P3', category: 'Test Infrastructure', affected: 'scripts/e2e-phase2-workbench.mjs', status: 'Confirmed', env: 'Chromium E2E', rootCause: 'Verified: scenarios 19-21 toggle 4 panels with waits + screenshot (~1.5s), exceeding PROJECT_SAVE_DEBOUNCE_MS (1200ms) so autosave clears the dirty dot before assertion.', files: ['scripts/e2e-phase2-workbench.mjs:384-395'], repro: 'Run node scripts/e2e-phase2-workbench.mjs.', fix: 'Assert editor text buffer survival and either disable autosave or complete toggles inside debounce window.', complexity: 'Small', phase: 'E' },
  { id: 'BUG-017', title: 'Local dist/ directory stale (commit 328a1ec5) vs HEAD & prod (b81ca588)', severity: 'P3', category: 'Build / Environment', affected: 'dist/build-manifest.json', status: 'Confirmed', env: 'Local workspace', rootCause: 'Verified: dist/build-manifest.json shows 328a1ec5 built 2026-12-23T05:14Z; prod shows b81ca588 built 05:35Z.', files: ['dist/build-manifest.json'], repro: 'Compare dist/build-manifest.json against https://code.ladestack.in/build-manifest.json.', fix: 'Rebuild locally with npm run build when validating local dist parity.', complexity: 'Small', phase: 'D' },
  { id: 'BUG-018', title: 'Cramped code editing column on 390x844 mobile viewport', severity: 'P3', category: 'Responsive Design', affected: 'VSCodeMode mobile layout', status: 'Confirmed', env: 'Chromium 390x844', rootCause: 'Verified visually in ide-390x844.png: zero horizontal overflow, but fixed activity bar leaves narrow editing surface.', files: ['src/components/workbench/WorkbenchShell.tsx'], repro: 'Open IDE project at 390x844 viewport.', fix: 'Consider collapsible bottom/drawer activity bar on viewports < 640px.', complexity: 'Medium', phase: 'D' },
  { id: 'BUG-019', title: 'ESLint emits 144 warnings (0 errors)', severity: 'P3', category: 'Code Quality', affected: 'src/ and apps/marketing/', status: 'Confirmed', env: 'npm run lint', rootCause: 'Verified: mostly @typescript-eslint/no-explicit-any and react-refresh/only-export-components.', files: ['src/components/CodeEditor.tsx','src/services/webcontainer/webcontainerService.ts'], repro: 'Run npm run lint.', fix: 'Gradually replace explicit any types and split non-component exports.', complexity: 'Medium', phase: 'E' },
];

// ── Coverage calculations ─────────────────────────────────────────────────
const totalFeatures = featureObjects.length;
const applicableFeatures = featureObjects.filter((f) => !['NOT SUPPORTED','NOT APPLICABLE','NOT IMPLEMENTED'].includes(f.functionalStatus)).length;
const testedFeatures = featureObjects.filter((f) => ['PASS','PARTIAL','FAIL','UNSTABLE'].includes(f.functionalStatus)).length;
const passFeatures = featureObjects.filter((f) => f.functionalStatus === 'PASS').length;
const partialFeatures = featureObjects.filter((f) => f.functionalStatus === 'PARTIAL').length;
const failFeatures = featureObjects.filter((f) => f.functionalStatus === 'FAIL').length;
const unstableFeatures = featureObjects.filter((f) => f.functionalStatus === 'UNSTABLE').length;
const placeholderFeatures = featureObjects.filter((f) => f.functionalStatus === 'PLACEHOLDER').length;
const blockedFeatures = featureObjects.filter((f) => f.functionalStatus === 'BLOCKED').length;
const notTestedFeatures = featureObjects.filter((f) => f.functionalStatus === 'NOT TESTED').length;
const notSupportedFeatures = featureObjects.filter((f) => f.functionalStatus === 'NOT SUPPORTED').length;

const totalExecSuites = (unitSum.total || 0) + (e2eSum.total || 0) + (coreRes.results?.length || 0) + (remRt.total || 0) + 1 + 1 + 4; // +MR-07 +standalone +static gates
const passedExecSuites = (unitSum.passed || 0) + (e2eSum.passed || 0) + (coreRes.results?.filter((r) => r.status === 'PASS').length || 0) + (remRt.passed || 0) + 1 + 1 + 4;
const failedExecSuites = (unitSum.failed || 0) + (e2eSum.failed || 0) + (remRt.failed || 0);
const timeoutExecSuites = (unitSum.timeout || 0) + (e2eSum.timeout || 0) + (remRt.timeout || 0);

const featureCoveragePct = ((testedFeatures / applicableFeatures) * 100).toFixed(1);
const functionalPassRatePct = ((passedExecSuites / totalExecSuites) * 100).toFixed(1);

// Category rollup
const catMap = new Map();
for (const f of featureObjects) {
  const row = catMap.get(f.category) || { category: f.category, total: 0, pass: 0, partial: 0, fail: 0, unstable: 0, other: 0 };
  row.total++;
  if (f.functionalStatus === 'PASS') row.pass++;
  else if (f.functionalStatus === 'PARTIAL') row.partial++;
  else if (f.functionalStatus === 'FAIL') row.fail++;
  else if (f.functionalStatus === 'UNSTABLE') row.unstable++;
  else row.other++;
  catMap.set(f.category, row);
}
const catRows = [...catMap.values()];

const sevCounts = {
  P0: BUGS.filter((b) => b.severity === 'P0').length,
  P1: BUGS.filter((b) => b.severity === 'P1').length,
  P2: BUGS.filter((b) => b.severity === 'P2').length,
  P3: BUGS.filter((b) => b.severity === 'P3').length,
};

// ── Write JSON & CSV Artifacts ────────────────────────────────────────────
fs.writeFileSync(path.join(OUT, 'FEATURE_INVENTORY.json'), JSON.stringify({ generatedAt: new Date().toISOString(), branch: BRANCH, commit: HEAD_COMMIT, prodCommit: PROD_COMMIT, total: totalFeatures, features: featureObjects }, null, 2));
fs.writeFileSync(path.join(OUT, 'FEATURE_STATUS_MATRIX.csv'), toCsv(
  ['featureId','category','featureName','advertisedSupport','implementationStatus','actualBehavior','testEnvironment','browser','functionalStatus','passedTests','failedTests','severity','issueIds','evidenceReference'],
  featureObjects,
));
fs.writeFileSync(path.join(OUT, 'BUG_REPORT.json'), JSON.stringify({ generatedAt: new Date().toISOString(), severityCounts: sevCounts, total: BUGS.length, bugs: BUGS }, null, 2));

const rtHeaders = ['Runtime','Version','Languages','Initialization','BasicExec','IntermediateExec','AdvancedExec','Packages','FileSystem','Terminal','Preview','Input','ErrorHandling','Offline','Limitations','IssueIDs','OverallStatus'];
fs.writeFileSync(path.join(OUT, 'RUNTIME_COMPATIBILITY_MATRIX.csv'), toCsv(rtHeaders, RUNTIMES.map((r) => Object.fromEntries(rtHeaders.map((h, i) => [h, r[i]])))));

const langHeaders = ['Language','Advertised','SyntaxHighlight','Autocomplete','Diagnostics','Formatting','Compilation','Execution','RuntimeEngine','Offline','OverallStatus','IssueIDs'];
fs.writeFileSync(path.join(OUT, 'LANGUAGE_SUPPORT_MATRIX.csv'), toCsv(langHeaders, LANGUAGES.map((r) => Object.fromEntries(langHeaders.map((h, i) => [h, r[i]])))));

const fwHeaders = ['Framework','Version','Advertised','Template','Detection','DepsAndRun','DevServer','Preview','HMR','Build','OverallStatus','Notes'];
fs.writeFileSync(path.join(OUT, 'FRAMEWORK_SUPPORT_MATRIX.csv'), toCsv(fwHeaders, FRAMEWORKS.map((r) => Object.fromEntries(fwHeaders.map((h, i) => [h, r[i]])))));

const xbHeaders = ['Browser','Channel','LocalMarketing','LocalIDE','ProdIDE','COOP_COEP','SharedArrayBuffer','WebAssembly','OverallStatus','Notes'];
const xbRows = [
  { Browser: 'Chromium', Channel: 'Playwright 1.62 / 1260', LocalMarketing: 'PASS (200)', LocalIDE: 'PASS (200)', ProdIDE: 'PASS (200)', COOP_COEP: 'true', SharedArrayBuffer: 'true', WebAssembly: 'true', OverallStatus: 'PASS', Notes: 'Full runtime & E2E verification executed.' },
  { Browser: 'Google Chrome', Channel: 'System chrome', LocalMarketing: 'NOT TESTED', LocalIDE: 'NOT TESTED', ProdIDE: 'PASS (200)', COOP_COEP: 'true', SharedArrayBuffer: 'true', WebAssembly: 'true', OverallStatus: 'PASS', Notes: '0 page errors, 0 native selects.' },
  { Browser: 'Microsoft Edge', Channel: 'System msedge', LocalMarketing: 'PASS (200)', LocalIDE: 'Loading slow (1.5s)', ProdIDE: 'PASS (200)', COOP_COEP: 'true', SharedArrayBuffer: 'true', WebAssembly: 'true', OverallStatus: 'PASS', Notes: '0 page errors, 0 native selects on prod /app/ide.' },
  { Browser: 'Firefox', Channel: 'Playwright 1538', LocalMarketing: 'BLOCKED (400 proxy)', LocalIDE: 'BLOCKED (400 proxy)', ProdIDE: 'BLOCKED (TLS issuer)', COOP_COEP: 'N/A', SharedArrayBuffer: 'N/A', WebAssembly: 'true', OverallStatus: 'BLOCKED', Notes: 'Host proxy 127.0.0.1:49846 returns 400 on localhost & SEC_ERROR_UNKNOWN_ISSUER on prod.' },
  { Browser: 'WebKit', Channel: 'Playwright 2336', LocalMarketing: 'BLOCKED (400 proxy)', LocalIDE: 'BLOCKED (400 proxy)', ProdIDE: 'BLOCKED (TLS issuer)', COOP_COEP: 'N/A', SharedArrayBuffer: 'N/A', WebAssembly: 'true', OverallStatus: 'BLOCKED', Notes: 'Host proxy 127.0.0.1:49846 blocks HTTPS/localhost.' },
  { Browser: 'Safari (macOS/iOS)', Channel: 'Real Safari', LocalMarketing: 'NOT TESTED', LocalIDE: 'NOT TESTED', ProdIDE: 'NOT TESTED', COOP_COEP: 'N/A', SharedArrayBuffer: 'N/A', WebAssembly: 'N/A', OverallStatus: 'NOT TESTED', Notes: 'No macOS/iOS device on Windows host.' },
];
fs.writeFileSync(path.join(OUT, 'BROWSER_COMPATIBILITY_MATRIX.csv'), toCsv(xbHeaders, xbRows));

const testCases = [
  ...unitSum.results.map((r, i) => ({ id: `TC-UNIT-${String(i+1).padStart(3,'0')}`, suite: 'existing-unit', target: r.script, status: r.status, durationMs: r.durationMs })),
  ...e2eSum.results.map((r, i) => ({ id: `TC-E2E-${String(i+1).padStart(3,'0')}`, suite: 'existing-e2e', target: r.script, status: r.status, durationMs: r.durationMs })),
  ...(coreRes.results || []).map((r) => ({ id: `TC-CORE-${r.id}`, suite: 'custom-browser-core', target: r.name, status: r.status })),
  ...(remRt.results || []).map((r) => ({ id: `TC-RT-${r.id}`, suite: 'remaining-runtimes', target: r.cmd, status: r.status, durationMs: r.durationMs })),
  { id: 'TC-WC-MR07', suite: 'webcontainer-mr07', target: 'scripts/mr07-browser-ecosystem-smoke.mjs', status: 'PASS', durationMs: 163000 },
  { id: 'TC-STD-001', suite: 'standalone-static-editor', target: 'npm --prefix standalone/static-editor test', status: 'PASS', durationMs: 10767 },
  { id: 'TC-GATE-001', suite: 'static-gates', target: 'npm run typecheck', status: 'PASS' },
  { id: 'TC-GATE-002', suite: 'static-gates', target: 'npm run lint', status: 'PASS' },
  { id: 'TC-GATE-003', suite: 'static-gates', target: 'npm run verify:deploy', status: 'PASS' },
  { id: 'TC-GATE-004', suite: 'static-gates', target: 'npm run verify:bundle', status: 'PASS' },
];
fs.writeFileSync(path.join(OUT, 'TEST_CASES.json'), JSON.stringify({ generatedAt: new Date().toISOString(), total: testCases.length, cases: testCases }, null, 2));
fs.writeFileSync(path.join(OUT, 'TEST_RESULTS.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  summary: {
    totalExecuted: totalExecSuites,
    passed: passedExecSuites,
    failed: failedExecSuites,
    timeout: timeoutExecSuites,
    passRatePct: Number(functionalPassRatePct),
  },
  suites: {
    existingUnit: { total: unitSum.total, passed: unitSum.passed, failed: unitSum.failed, timeout: unitSum.timeout },
    existingE2E: { total: e2eSum.total, passed: e2eSum.passed, failed: e2eSum.failed, timeout: e2eSum.timeout },
    customBrowserCore: { total: coreRes.results.length, passed: coreRes.results.filter((r) => r.status === 'PASS').length, partial: coreRes.results.filter((r) => r.status === 'PARTIAL').length, fail: coreRes.results.filter((r) => r.status === 'FAIL').length },
    remainingRuntimes: { total: remRt.total, passed: remRt.passed, failed: remRt.failed, timeout: remRt.timeout },
    webContainerMr07: { total: 1, passed: 1, failed: 0 },
    standaloneStaticEditor: { total: 9, passed: 9, failed: 0 },
    staticGates: { total: 4, passed: 4, failed: 0 },
  },
}, null, 2));

// ── Markdown Reports ──────────────────────────────────────────────────────
const writeMd = (name, content) => fs.writeFileSync(path.join(OUT, name), content);

writeMd('EXECUTIVE_SUMMARY.md', `# GB Coder Complete Application Feature Audit — Executive Summary

- **Audit Date:** ${DATE}
- **Audit Mode:** Strictly read-only / audit-only (zero application source modifications, zero unauthorized commits/pushes/deploys, \`.perch/\` untouched)
- **Git Branch:** \`${BRANCH}\`
- **Commit Audited (HEAD):** \`${HEAD_COMMIT}\` (10 commits ahead of prompt baseline \`76efc2fe\`)
- **Live Production Commit:** \`${PROD_COMMIT}\` (verified via \`https://code.ladestack.in/build-manifest.json\`)

## Key Metrics

| Metric | Value |
| --- | --- |
| Total discovered features | ${totalFeatures} |
| Applicable implemented/advertised features | ${applicableFeatures} |
| Features with executed functional tests | ${testedFeatures} (${featureCoveragePct}% coverage) |
| Fully working (PASS) | ${passFeatures} |
| Partially working (PARTIAL) | ${partialFeatures} |
| Broken (FAIL) | ${failFeatures} |
| Unstable (UNSTABLE) | ${unstableFeatures} |
| Placeholder / Retired in /app/ | ${placeholderFeatures} |
| Blocked (env/auth/proxy) | ${blockedFeatures} |
| Not tested (Safari) | ${notTestedFeatures} |
| Not supported (intentional) | ${notSupportedFeatures} |
| Total test suites/checks executed | ${totalExecSuites} |
| Passed / Failed / Timeout | ${passedExecSuites} / ${failedExecSuites} / ${timeoutExecSuites} |
| Functional suite pass rate | ${functionalPassRatePct}% |

## Bottom-Line Assessment

GB Coder's core browser-only multi-runtime IDE architecture is **genuinely implemented and functional**: all **17 registered runtime engines** and all **3 browser-side compiler toolchains** executed real code in real Chromium with verified stdout/artifacts. Cross-origin isolation (COOP/COEP), lazy boot (zero unauthorized WASM/WebContainer downloads on load), Monaco workers (15/15), local IndexedDB persistence, PWA offline shell reload (55ms), and sandbox isolation all passed.

**Top issues requiring remediation:**
1. **P1 (BUG-001, BUG-002):** Retired Gemini model \`gemini-1.5-flash\` / \`gemini-1.5-pro\` hardcoded in \`api/ai/inline-completion.js:58\`, \`geminiProvider.ts:277\`, and \`providerCatalog.ts\`.
2. **P1 (BUG-003):** 4 HIGH transitive dependency advisories in \`root\`, \`root-prod\`, and \`apps/marketing\` (\`astro -> svgo -> css-select -> domutils <= 4.0.2\`, build-time only).
3. **P2 (BUG-004):** Marketing site advertises QR Mobile Preview, but \`/app/\` retired \`/mpreview/:id\`.
4. **P2 (BUG-005):** False-positive \`Session Recovered\` modal pops up after IndexedDB already saved edits, and \`Escape\` does not dismiss it.
5. **P2 (BUG-006):** CDN single-point-of-failure caused DuckDB-WASM to time out in \`mr11-browser-db-smoke.mjs\` (succeeded earlier in \`fx04-browser-smoke.mjs\`).
6. **P2 (BUG-007):** Marketing root \`/\` and \`/api/*\` lack CSP and \`X-Content-Type-Options: nosniff\` headers.
`);

writeMd('README.md', `# GB Coder Complete Feature Audit Package

Audit conducted on **${DATE}** against branch \`${BRANCH}\`, commit \`${HEAD_COMMIT}\` (matching live production \`https://code.ladestack.in/\`).

## Contents

- \`EXECUTIVE_SUMMARY.md\` — High-level status, metrics, and top findings
- \`FEATURE_INVENTORY.json\` — Complete 82-entry feature inventory
- \`FEATURE_STATUS_MATRIX.csv\` — Filterable feature health matrix
- \`TEST_CASES.json\` / \`TEST_RESULTS.json\` — Structured test executions and counts
- \`RUNTIME_AUDIT.md\` / \`RUNTIME_COMPATIBILITY_MATRIX.csv\` — All 17 runtimes + 3 compilers
- \`LANGUAGE_SUPPORT_MATRIX.csv\` — Editor vs execution support per language
- \`FRAMEWORK_SUPPORT_MATRIX.csv\` — Live vs historical MR-14 framework results
- \`BROWSER_COMPATIBILITY_MATRIX.csv\` — Chromium, Chrome, Edge, Firefox, WebKit, Safari
- \`SECURITY_AUDIT.md\` — Supply chain, headers, isolation, static scan
- \`PERFORMANCE_REPORT.md\` — Cold load, bundle size, Monaco latency, runtime timings
- \`BUG_REPORT.md\` / \`BUG_REPORT.json\` — 19 documented issues (P1-P3)
- \`PRIORITIZED_FIX_ROADMAP.md\` — Phased remediation plan (A through E)
- \`TEST_COVERAGE_REPORT.md\` — Coverage formulas and denominators
- \`COMPLETE_AUDIT_REPORT.html\` / \`COMPLETE_AUDIT_REPORT.pdf\` — Consolidated report
- \`evidence/\` — Screenshots, runtime stdout logs, browser logs, sanitized network logs, raw test logs
`);

writeMd('RUNTIME_AUDIT.md', `# Runtime Engine & Compiler Audit

Every registered runtime in \`src/services/runtime/runtimeCatalog.ts\` (17 engines) plus all 3 compiler toolchains in \`src/services/compiler/manifest.ts\` were tested in real Chromium against real execution workloads.

| Runtime / Toolchain | Version | Status | Verified Output / Evidence |
| --- | --- | --- | --- |
${RUNTIMES.map((r) => `| ${r[0]} | ${r[1]} | **${r[16]}** | ${r[4]} (${r[5]}) |`).join('\n')}

## Architecture Compliance Verified

- **Browser-only execution:** Confirmed. \`/api/sandbox/execute\` returns \`404\` in production and \`410\` in Vite dev middleware.
- **Lazy boot:** Confirmed. Opening \`/app/\` and \`/app/ide\` makes **0** WASM/CDN/WebContainer requests until explicit user authorization.
- **Deterministic detection/ranking:** Confirmed. \`mr01\`, \`mr02\`, \`mr03\`, \`mr04\` suites passed without AI dependency.
- **CDN dependency risk (BUG-006):** All WASM/DB/compiler runtimes fetch pinned artifacts from \`cdn.jsdelivr.net\` or \`webr.r-wasm.org\`. DuckDB-WASM timed out on jsDelivr during \`mr11-browser-db-smoke.mjs\` after passing in \`fx04-browser-smoke.mjs\`.
`);

writeMd('SECURITY_AUDIT.md', `# Security & Supply-Chain Audit

## 1. Dependency Audits (\`npm audit\`)

| Workspace | Critical | High | Moderate | Low | Total |
| --- | --- | --- | --- | --- | --- |
| Root (\`package.json\`) | ${auditRoot.metadata?.vulnerabilities?.critical ?? 0} | ${auditRoot.metadata?.vulnerabilities?.high ?? 0} | ${auditRoot.metadata?.vulnerabilities?.moderate ?? 0} | ${auditRoot.metadata?.vulnerabilities?.low ?? 0} | ${auditRoot.metadata?.vulnerabilities?.total ?? 0} |
| Root prod (\`--omit=dev\`) | ${auditRootProd.metadata?.vulnerabilities?.critical ?? 0} | ${auditRootProd.metadata?.vulnerabilities?.high ?? 0} | ${auditRootProd.metadata?.vulnerabilities?.moderate ?? 0} | ${auditRootProd.metadata?.vulnerabilities?.low ?? 0} | ${auditRootProd.metadata?.vulnerabilities?.total ?? 0} |
| Marketing (\`apps/marketing\`) | ${auditMkt.metadata?.vulnerabilities?.critical ?? 0} | ${auditMkt.metadata?.vulnerabilities?.high ?? 0} | ${auditMkt.metadata?.vulnerabilities?.moderate ?? 0} | ${auditMkt.metadata?.vulnerabilities?.low ?? 0} | ${auditMkt.metadata?.vulnerabilities?.total ?? 0} |
| Standalone (\`standalone/static-editor\`) | ${auditStd.metadata?.vulnerabilities?.critical ?? 0} | ${auditStd.metadata?.vulnerabilities?.high ?? 0} | ${auditStd.metadata?.vulnerabilities?.moderate ?? 0} | ${auditStd.metadata?.vulnerabilities?.low ?? 0} | ${auditStd.metadata?.vulnerabilities?.total ?? 0} |
| Server (\`server/\`) | ${auditSrv.metadata?.vulnerabilities?.critical ?? 0} | ${auditSrv.metadata?.vulnerabilities?.high ?? 0} | ${auditSrv.metadata?.vulnerabilities?.moderate ?? 0} | ${auditSrv.metadata?.vulnerabilities?.low ?? 0} | ${auditSrv.metadata?.vulnerabilities?.total ?? 0} |

Note: The 4 HIGH entries across root/root-prod/marketing trace to one build-time chain: \`astro >= 5.16.0 -> svgo -> css-select -> domutils <= 4.0.2\` (2 High: \`GHSA-42h4-gpjh-8xhf\`, \`GHSA-67qx-9g9r-35qr\`; 4 Moderate). Zero browser-bundle exposure. Do **not** run \`npm audit fix --force\`, which downgrades Astro to \`5.15.9\`.

## 2. Static Source & Build Scan

- **Source files scanned:** ${secScan.totalFilesScanned}
- **Built \`dist/\` files scanned:** ${secScan.distFilesScanned}
- **Leaked secret patterns in \`dist/\`:** **${secScan.distSecretMatches?.length ?? 0}**
- **Legacy \`localhost:3001\` PTY refs in \`src/\`:** **${secScan.serverRefsInSrc?.length ?? 0}**
- **\`postMessage('*')\` hits:** 3 (all child-to-parent inside opaque-origin \`srcDoc\` iframes: \`consoleBridge.ts\`, \`dotnetBundle.ts\`)
- **Deprecated Gemini model IDs:** Caught in \`api/ai/inline-completion.js:58\`, \`geminiProvider.ts:41,50,277\`, \`providerCatalog.ts:101,111\` (BUG-001, BUG-002).

## 3. Live Production Security Headers

| Route | Status | COOP | COEP | CSP | X-Content-Type-Options |
| --- | --- | --- | --- | --- | --- |
| \`/\` | 200 | missing | missing | **missing** | **missing** |
| \`/app/\` | 200 | \`same-origin\` | \`require-corp\` | present | \`nosniff\` |
| \`/ide\` | 200 | \`same-origin\` | \`require-corp\` | present | \`nosniff\` |
| \`/github/octocat/hello-world\` | 200 | \`same-origin\` | \`require-corp\` | present | \`nosniff\` |
| \`/api/health\` | 200 | missing | missing | **missing** | **missing** |
| \`/api/sandbox/execute\` | 404 | - | - | - | - |

## 4. Isolation & Existing Security Test Suites

All existing security suites passed: \`audit-api-byok-security.mjs\`, \`audit-sandbox-command-security.mjs\`, \`phase1h-security-acceptance-tests.mjs\`, \`phase1h1-security-tests.mjs\`, \`phase5-security-hardening-tests.mjs\`, \`verify-byok-security-gate.mjs\`, \`mr00-browser-only-execution-tests.mjs\`, \`e2e-import-trust-gating.mjs\`, \`fx02\` SRI corruption rejection, and \`fx04\` opaque iframe isolation.

## 5. Untested Security Areas

- Live authenticated Supabase RLS cross-tenant attack tests (requires test accounts)
- Live Upstash Redis short-link rate-limiting tests (requires credentials)
- Aggressive production fuzzing/scanning (intentionally excluded in audit-only mode)
`);

writeMd('PERFORMANCE_REPORT.md', `# Performance & Stability Report

Measured on Windows 11 host, Node v26.4.0, Playwright Chromium headless (2026-12-22).

## Bundle & Startup Metrics

| Metric | Measured Value | Target / Note |
| --- | --- | --- |
| Initial critical JS (\`verify:bundle\`) | 519.5 kB raw (157.5 kB gzip) | Under 650 kB threshold; heavy chunks verified absent |
| Initial CSS | 178.8 kB raw (34.6 kB gzip) | Clean split |
| Cold dashboard load (\`APP-01\`) | 2942 ms | 12 initial requests, 0 eager WASM |
| PWA cold load (\`FX-05\`) | 1479 ms | 14 precache entries |
| PWA offline reload (\`FX-05\`) | 55 ms | Scoped cache eviction verified |
| Monaco 5,000-line update (\`MON-02\`) | 14 ms | Zero UI freeze |
| Responsive overflow (7 viewports) | 0 overflow | 1920x1080 down to 360x800 |
| Live production \`dist/\` total | 65.8 MB | Includes multi-locale Astro static pages + icons |

## Runtime Smoke Execution Durations (Cold Start + Test Workload)

| Runtime / Test | Total Test Duration |
| --- | --- |
${remRt.results.map((r) => `| ${r.id} | ${(r.durationMs / 1000).toFixed(1)}s (${r.status}) |`).join('\n')}
| WebContainer MR-07 (Vite TS + Hono + Fastify) | 163.0s (PASS) |
| Pyodide MR-08 (Full scientific + pytest) | 70.9s (PASS) |
| PHP + WordPress 6.7 + Ruby 3.4 MR-09 | 28.0s (PASS) |
| .NET 8.0.34 Blazor + Mono Worker FX-02 | 25.9s (PASS) |

## Limitations

- Cold WASM runtimes download 1 MB to 34 MB from external CDNs on first activation; warm execution is typically 1-80 ms.
- Exact browser RAM peaks were not continuously profiled across multi-runtime sessions.
`);

writeMd('BUG_REPORT.md', `# GB Coder Audit — Confirmed Bug & Issue Report

Severity Summary: **P0 Critical: ${sevCounts.P0}** | **P1 High: ${sevCounts.P1}** | **P2 Medium: ${sevCounts.P2}** | **P3 Low: ${sevCounts.P3}** | **Total: ${BUGS.length}**

${BUGS.map((b) => `## ${b.id} [${b.severity}] — ${b.title}

- **Category:** ${b.category}
- **Affected Feature:** ${b.affected}
- **Status:** ${b.status}
- **Environment:** ${b.env}
- **Files:** ${b.files.map((f) => `\`${f}\``).join(', ')}
- **Steps to Reproduce:** ${b.repro}
- **Root Cause:** ${b.rootCause}
- **Recommended Fix:** ${b.fix}
- **Complexity:** ${b.complexity} | **Roadmap Phase:** Phase ${b.phase}
`).join('\n')}`);

writeMd('PRIORITIZED_FIX_ROADMAP.md', `# Prioritized Remediation Roadmap

No fixes were implemented during this audit-only engagement. Recommended execution order:

## Phase A — Security & Supply Chain (Critical / High)
- **BUG-003 (P1, Medium):** Monitor/update \`astro\`/\`svgo\`/\`css-select\` to resolve \`domutils <= 4.0.2\` (do not use \`npm audit fix --force\`). Re-run \`npm audit\`, \`npm run build\`, and marketing route checks.

## Phase B — High-Priority Broken Features
- **BUG-001 (P1, Small):** Update \`api/ai/inline-completion.js:58\` from retired \`gemini-1.5-flash\` to live Gemini Flash model.
- **BUG-002 (P1, Small):** Update \`geminiProvider.ts:277\` and \`providerCatalog.ts:101,111\` to live Gemini models.
  - Regression tests: live BYOK \`testConnection()\` and inline-completion smoke.

## Phase C — Medium-Priority Functional, Security & UX Issues
- **BUG-004 (P2, Small):** Align marketing QR Mobile Preview claims with \`/app/\` retired status (or restore feature).
- **BUG-005 (P2, Small):** Clear \`snapshotService\` autosave slot on IndexedDB flush; bind \`Escape\` to dismiss \`SessionRecoveryModal\`.
- **BUG-006 (P2, Medium):** Add CDN mirror fallback + retry backoff for WASM/DB runtimes (DuckDB-WASM resilience).
- **BUG-007 (P2, Small):** Add baseline security headers (CSP, \`nosniff\`, Referrer-Policy) for \`/\` and \`/api/*\` in \`vercel.json\`.
- **BUG-008 (P2, Small):** Separate offline probe error code from \`CHUNK_LOAD_BLOCKED_UNSAVED\` in \`chunkRecovery.ts\`.
- **BUG-009 (P2, Small):** Add \`aria-label\` to 2 unlabeled \`<input>\` elements in IDE explorer.

## Phase D — Low-Priority Polish & Documentation Sync
- **BUG-010 (P2/D, Small):** Sync Vite version (\`v7.3.8\`), telemetry disclosures, ZIP permission claim, and JS/TS debugger docs.
- **BUG-017 (P3, Small):** Rebuild local \`dist/\` when checking parity against live prod.
- **BUG-018 (P3, Medium):** Improve narrow mobile IDE toolbar ergonomics (<640px).

## Phase E — Test Infrastructure Improvements
- **BUG-011..016, BUG-019 (P3, Small-Medium):** Update outdated test assumptions in \`verify-deploy-config.mjs --verify-release\`, \`webcontainer-lifecycle-hardening-tests.mjs\`, \`e2e-phase08-webcontainer-smoke.mjs\`, \`e2e-workspace-app.mjs\`, and \`e2e-phase2-workbench.mjs\`; close dangling handle in \`fx06-tests.mjs\`; gradually clean 144 ESLint warnings.
`);

writeMd('TEST_COVERAGE_REPORT.md', `# Test Coverage Report

## Formulas & Denominators

- **Feature testing coverage:** Tested features (${testedFeatures}) / Applicable discovered features (${applicableFeatures}) × 100 = **${featureCoveragePct}%**
  - Excluded from denominator: ${notSupportedFeatures} intentionally unsupported capabilities.
  - Note: Coverage reflects **discovered features (${totalFeatures})** only; undiscovered hidden flows are not claimed.
- **Suite execution pass rate:** Passed (${passedExecSuites}) / Total executed suites (${totalExecSuites}) × 100 = **${functionalPassRatePct}%**

## Category Health Breakdown

| Category | Total | Pass | Partial | Fail | Unstable | Other (Blocked/Placeholder/Not Tested/Unsupported) |
| --- | --- | --- | --- | --- | --- | --- |
${catRows.map((c) => `| ${c.category} | ${c.total} | ${c.pass} | ${c.partial} | ${c.fail} | ${c.unstable} | ${c.other} |`).join('\n')}

## Existing Automated Suite Results

- **Existing unit/integration/security scripts:** ${unitSum.total} total — **${unitSum.passed} PASS**, **${unitSum.failed} FAIL** (\`verify-import-chunk-recovery.mjs\`, \`webcontainer-lifecycle-hardening-tests.mjs\`), **${unitSum.timeout} TIMEOUT** (\`fx06-tests.mjs\` printed 4/4 pass then hung).
- **Existing browser E2E scripts:** ${e2eSum.total} total — **${e2eSum.passed} PASS**, **${e2eSum.failed} FAIL** (\`e2e-phase2-workbench.mjs\`, \`e2e-phase08-webcontainer-smoke.mjs\`, \`mr15-cross-browser-smoke.mjs\`), **${e2eSum.timeout} TIMEOUT** (\`e2e-workspace-app.mjs\`).
- **Remaining MR-10/11/12 runtimes:** ${remRt.total} total — **${remRt.passed} PASS**, **${remRt.failed} FAIL** (\`duckdb\` CDN timeout).
- **WebContainer MR-07:** 1/1 **PASS**.
- **Standalone Static Editor:** 9/9 **PASS**.
- **Static Gates:** 4/4 **PASS** (\`typecheck\`, \`lint\`, \`verify:deploy\`, \`verify:bundle\`).
- **Custom Browser Core + Prod Smoke:** 17 checks — **15 PASS, 2 PARTIAL, 0 FAIL**.
`);

// ── HTML & PDF Consolidated Report ────────────────────────────────────────
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>GB Coder — Complete Application Feature Audit</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #1a1a1a; max-width: 1080px; margin: 0 auto; padding: 32px; line-height: 1.5; }
  h1 { font-size: 28px; margin-bottom: 4px; border-bottom: 2px solid #0969da; padding-bottom: 8px; }
  h2 { font-size: 20px; margin-top: 28px; color: #0969da; border-bottom: 1px solid #d0d7de; padding-bottom: 4px; }
  .meta { color: #57606a; font-size: 13px; margin-bottom: 20px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 16px 0; }
  .kpi { border: 1px solid #d0d7de; border-radius: 6px; padding: 12px; background: #f6f8fa; }
  .kpi .val { font-size: 24px; font-weight: 700; color: #1f2328; }
  .kpi .lbl { font-size: 12px; color: #57606a; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; margin: 12px 0; }
  th, td { border: 1px solid #d0d7de; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f6f8fa; font-weight: 600; }
  .badge { display: inline-block; padding: 1px 6px; border-radius: 4px; font-weight: 600; font-size: 11px; }
  .PASS { background: #dafbe1; color: #116329; }
  .FAIL, .P1 { background: #ffebe9; color: #cf222e; }
  .PARTIAL, .UNSTABLE, .P2 { background: #fff8c5; color: #9a6700; }
  .BLOCKED, .PLACEHOLDER, .P3 { background: #ddf4ff; color: #0969da; }
  code { background: #f6f8fa; padding: 1px 4px; border-radius: 3px; font-size: 11px; }
</style>
</head>
<body>
<h1>GB Coder — Complete Application Feature Audit</h1>
<div class="meta">Date: ${DATE} | Branch: <code>${BRANCH}</code> | Audited HEAD &amp; Live Prod Commit: <code>${PROD_COMMIT}</code> | Mode: Audit-Only</div>
<div class="kpis">
  <div class="kpi"><div class="val">${totalFeatures}</div><div class="lbl">Discovered Features</div></div>
  <div class="kpi"><div class="val">${featureCoveragePct}%</div><div class="lbl">Feature Test Coverage (${testedFeatures}/${applicableFeatures})</div></div>
  <div class="kpi"><div class="val">${functionalPassRatePct}%</div><div class="lbl">Suite Pass Rate (${passedExecSuites}/${totalExecSuites})</div></div>
  <div class="kpi"><div class="val">17 / 17</div><div class="lbl">Runtime Engines Executed Live</div></div>
</div>

<h2>1. Category Health Summary</h2>
<table><thead><tr><th>Category</th><th>Total</th><th>Pass</th><th>Partial</th><th>Fail</th><th>Unstable</th><th>Other</th></tr></thead><tbody>
${catRows.map((c) => `<tr><td>${esc(c.category)}</td><td>${c.total}</td><td>${c.pass}</td><td>${c.partial}</td><td>${c.fail}</td><td>${c.unstable}</td><td>${c.other}</td></tr>`).join('')}
</tbody></table>

<h2>2. Runtime &amp; Compiler Matrix (17 Engines + 3 Compilers)</h2>
<table><thead><tr><th>Runtime</th><th>Version</th><th>Init</th><th>Basic</th><th>Intermediate</th><th>Offline</th><th>Status</th><th>Limitations</th></tr></thead><tbody>
${RUNTIMES.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[3])}</td><td>${esc(r[4])}</td><td>${esc(r[5])}</td><td>${esc(r[13])}</td><td><span class="badge ${esc(r[16])}">${esc(r[16])}</span></td><td>${esc(r[14])}</td></tr>`).join('')}
</tbody></table>

<h2>3. Confirmed Bugs &amp; Issues (${BUGS.length}: P0=${sevCounts.P0}, P1=${sevCounts.P1}, P2=${sevCounts.P2}, P3=${sevCounts.P3})</h2>
<table><thead><tr><th>ID</th><th>Severity</th><th>Title</th><th>Affected</th><th>Phase</th></tr></thead><tbody>
${BUGS.map((b) => `<tr><td>${esc(b.id)}</td><td><span class="badge ${esc(b.severity)}">${esc(b.severity)}</span></td><td>${esc(b.title)}</td><td><code>${esc(b.affected)}</code></td><td>${esc(b.phase)}</td></tr>`).join('')}
</tbody></table>

<h2>4. Browser Compatibility Matrix</h2>
<table><thead><tr><th>Browser</th><th>Local Marketing</th><th>Local IDE</th><th>Prod IDE</th><th>Status</th><th>Notes</th></tr></thead><tbody>
${xbRows.map((r) => `<tr><td>${esc(r.Browser)}</td><td>${esc(r.LocalMarketing)}</td><td>${esc(r.LocalIDE)}</td><td>${esc(r.ProdIDE)}</td><td><span class="badge ${esc(r.OverallStatus)}">${esc(r.OverallStatus)}</span></td><td>${esc(r.Notes)}</td></tr>`).join('')}
</tbody></table>

<h2>5. Complete Feature Inventory (${totalFeatures})</h2>
<table><thead><tr><th>ID</th><th>Category</th><th>Feature</th><th>Status</th><th>Severity</th><th>Observed Behavior</th></tr></thead><tbody>
${featureObjects.map((f) => `<tr><td>${esc(f.featureId)}</td><td>${esc(f.category)}</td><td>${esc(f.featureName)}</td><td><span class="badge ${esc(f.functionalStatus)}">${esc(f.functionalStatus)}</span></td><td>${esc(f.severity)}</td><td>${esc(f.actualBehavior)}</td></tr>`).join('')}
</tbody></table>
</body></html>`;
fs.writeFileSync(path.join(OUT, 'COMPLETE_AUDIT_REPORT.html'), html);

// Render PDF via Playwright Chromium
let pdfGenerated = false;
try {
  const b = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setContent(html, { waitUntil: 'load' });
  await p.pdf({ path: path.join(OUT, 'COMPLETE_AUDIT_REPORT.pdf'), format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
  await b.close();
  pdfGenerated = true;
} catch (err) {
  console.error('PDF generation failed:', err.message);
}

// Create ZIP archive containing complete audit folder
const zipPath = path.join(ROOT, 'GB_Coder_Complete_Feature_Audit.zip');
const zip = new JSZip();
function addDirToZip(dirPath, zipFolder) {
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      addDirToZip(full, zipFolder.folder(entry.name));
    } else {
      zipFolder.file(entry.name, fs.readFileSync(full));
    }
  }
}
addDirToZip(OUT, zip.folder('GB_Coder_Complete_Feature_Audit'));
const zipBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
fs.writeFileSync(zipPath, zipBuf);

console.log(JSON.stringify({
  totalFeatures,
  applicableFeatures,
  testedFeatures,
  featureCoveragePct,
  totalExecSuites,
  passedExecSuites,
  failedExecSuites,
  timeoutExecSuites,
  functionalPassRatePct,
  sevCounts,
  pdfGenerated,
  zipPath,
  zipBytes: zipBuf.length,
}, null, 2));

import { JS_TS_ECOSYSTEM_MATRIX } from '../webcontainer/jsEcosystemDiagnostics';
import { TOOLCHAIN_CAPABILITY_MATRIX } from '../compiler/manifest';
import { RUNTIME_DESCRIPTORS } from './runtimeCatalog';
import {
  DRIZZLE_LICENSE_SPDX,
  DRIZZLE_VERSION,
  DUCKDB_LICENSE_SPDX,
  DUCKDB_VERSION,
  KYSELY_LICENSE_SPDX,
  KYSELY_VERSION,
  SQLITE_LICENSE_SPDX,
  SQLITE_WASM_VERSION,
} from '../database/manifest';
import {
  DOTNET_WASM_SUPPORTED_MAJORS,
  FENGARI_VERSION,
  SWIPL_VERSION,
  WASMER_LICENSE_SPDX,
  WASMER_SDK_VERSION,
  WASMOON_VERSION,
  WEBR_VERSION,
} from '../nativeRuntime/mr10Manifest';
import { PYODIDE_VERSION } from '../nativeRuntime/pythonEcosystem';
import { RUBY_WASM_VERSION } from '../nativeRuntime/phpWordPressRubyEcosystem';

/**
 * Central Versioned Compatibility Matrix (MR-15.1 Exact PDF Reconciliation).
 *
 * Single source of truth strictly aligned to the original PDF inventories:
 * - 17 registered runtime and embedded database engines
 * - Exact 50 original framework and library entries (zero substitutions)
 * - Exact 23 original language roadmap entries (zero substitutions)
 * - Additional implemented entries preserved separately in `additionalFrameworks`
 *   and `additionalLanguages`.
 *
 * Strictly zero heavy imports: reading this matrix never downloads or boots engines.
 */

export const COMPATIBILITY_MATRIX_VERSION = '2026.12.20-mr15.1' as const;
export const COMPATIBILITY_REVIEW_DATE = '2026-12-20' as const;

export type CompatibilitySupportStatus =
  | 'supported'
  | 'experimental'
  | 'limited'
  | 'precompiled-only'
  | 'unsupported';

export type CompatibilityVerificationMethod =
  | 'browser-verified'
  | 'browser-smoke'
  | 'source-inspection'
  | 'manifest-audit';

export interface RuntimeCompatibilityEntry {
  id: string;
  name: string;
  category: string;
  version: string;
  supportLevel: string;
  browsers: readonly string[];
  license: string;
  commercialUseStatus: string;
  verificationMethod: string;
  evidenceRefs: readonly string[];
  limitations: readonly string[];
}

export interface FrameworkCompatibilityEntry {
  id: string;
  displayName: string;
  ecosystem: 'js-ts' | 'python' | 'php' | 'ruby' | 'dotnet' | 'r' | 'lua' | 'prolog' | 'data' | 'database-orm' | 'wasm-misc';
  runtimeId: string;
  versionPin: string;
  status: CompatibilitySupportStatus;
  verificationMethod: CompatibilityVerificationMethod;
  browsers: readonly string[];
  license: string;
  supportedFeatures: readonly string[];
  limitations: readonly string[];
  evidenceRef: string;
}

export interface LanguageToolchainEntry {
  languageId: string;
  displayName: string;
  fileExtensions: readonly string[];
  editorSupport: string;
  sourceCompilation: string;
  artifactExecution: string;
  debuggingSupport: string;
  toolchainPackage: string;
  toolchainVersion: string;
  license: string;
  limitations: readonly string[];
}

export interface CompatibilityMatrixSnapshot {
  version: string;
  reviewedAt: string;
  runtimes: readonly RuntimeCompatibilityEntry[];
  /** Exact 50 original PDF framework/library entries. */
  frameworks: readonly FrameworkCompatibilityEntry[];
  /** Exact 23 original PDF language roadmap entries. */
  languages: readonly LanguageToolchainEntry[];
  /** Additional implemented frameworks/handlers preserved separately. */
  additionalFrameworks: readonly FrameworkCompatibilityEntry[];
  /** Additional implemented/evaluated language toolchains preserved separately. */
  additionalLanguages: readonly LanguageToolchainEntry[];
}

const DEFAULT_BROWSERS = ['Chromium (COOP/COEP)', 'Firefox (COOP/COEP)', 'Safari (COOP/COEP)'] as const;

// 1. JS/TS (18 exact original entries)
const JS_TS_FRAMEWORK_ENTRIES: readonly FrameworkCompatibilityEntry[] = JS_TS_ECOSYSTEM_MATRIX.map((entry) => ({
  id: entry.id,
  displayName: entry.displayName,
  ecosystem: 'js-ts',
  runtimeId: 'webcontainer',
  versionPin: entry.recommendedVersions,
  status:
    entry.capabilities.build === 'supported' || entry.capabilities.apiRoutes === 'supported'
      ? entry.verificationStatus === 'browser-verified'
        ? 'supported'
        : 'experimental'
      : entry.capabilities.devServer === 'limited'
        ? 'limited'
        : 'experimental',
  verificationMethod: entry.verificationStatus === 'browser-verified' ? 'browser-verified' : 'source-inspection',
  browsers: DEFAULT_BROWSERS,
  license: 'MIT / Upstream',
  supportedFeatures: [
    entry.capabilities.install !== 'unsupported' ? 'install' : '',
    entry.capabilities.devServer !== 'unsupported' ? 'dev-server' : '',
    entry.capabilities.build !== 'unsupported' ? 'build' : '',
    entry.capabilities.apiRoutes !== 'unsupported' ? 'api-routes' : '',
    entry.capabilities.ssr !== 'unsupported' ? 'ssr' : '',
  ].filter(Boolean),
  limitations: [...entry.nativeConstraints, ...entry.knownLimitations],
  evidenceRef:
    entry.verificationStatus === 'browser-verified'
      ? ['vite', 'fastify', 'hono'].includes(entry.id)
        ? 'scripts/mr07-browser-ecosystem-smoke.mjs'
        : ['angular', 'nextjs'].includes(entry.id)
          ? 'scripts/mr15-1-verify-remaining-js.mjs'
          : 'reports/mr14-js-frameworks-browser.json'
      : 'src/services/webcontainer/jsEcosystemDiagnostics.ts',
}));

// Remaining 32 exact original PDF framework/library entries (total 18 + 32 = 50)
const ORIGINAL_NON_JS_FRAMEWORK_ENTRIES: readonly FrameworkCompatibilityEntry[] = [
  // Python (11)
  { id: 'py-numpy', displayName: 'NumPy', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['arrays', 'linear-algebra'], limitations: ['Lockfile-pinned wheel only'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-pandas', displayName: 'Pandas', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['dataframes', 'csv-json'], limitations: ['Browser heap limits large datasets'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-scipy', displayName: 'SciPy', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['scientific-compute'], limitations: ['Large WASM wheel download'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-matplotlib', displayName: 'Matplotlib', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'PSF-based', supportedFeatures: ['static-plot-png-svg'], limitations: ['Non-interactive Agg backend only'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-scikit-learn', displayName: 'scikit-learn', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['ml-algorithms'], limitations: ['Large WASM wheel; single-threaded execution'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-sympy', displayName: 'SymPy', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['symbolic-math'], limitations: ['CPU-bound inside browser worker'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-networkx', displayName: 'NetworkX', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['graph-analysis'], limitations: ['Pure-Python graph operations bound by browser memory'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-pytest', displayName: 'pytest', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['unit-tests', 'assertions'], limitations: ['No native subprocess plugins'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-flask', displayName: 'Flask', ecosystem: 'python', runtimeId: 'pyodide', versionPin: 'not-in-lockfile', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: [], limitations: ['Missing from Pyodide 0.27.8 lockfile; app.run() TCP sockets unsupported; PyPI blocked by CSP'], evidenceRef: 'src/services/orchestration/packageManager.ts' },
  { id: 'py-django', displayName: 'Django', ecosystem: 'python', runtimeId: 'pyodide', versionPin: 'not-in-lockfile', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: [], limitations: ['runserver TCP sockets and native DB drivers unsupported in Pyodide'], evidenceRef: 'src/services/orchestration/packageManager.ts' },
  { id: 'py-fastapi', displayName: 'FastAPI', ecosystem: 'python', runtimeId: 'pyodide', versionPin: 'not-in-lockfile', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Missing from Pyodide 0.27.8 lockfile; uvicorn TCP server and native pydantic-core wheels unsupported'], evidenceRef: 'src/services/orchestration/packageManager.ts' },

  // PHP (4)
  { id: 'php-wordpress', displayName: 'WordPress', ecosystem: 'php', runtimeId: 'wordpress-playground', versionPin: '6.7 / 3.1.68', status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'GPL-2.0-or-later', supportedFeatures: ['sqlite-dropin', 'themes', 'plugins', 'blueprints'], limitations: ['No wp.org downloads or SMTP; GPL-2.0-or-later redistribution review required'], evidenceRef: 'scripts/mr09-browser-php-wp-ruby-smoke.mjs' },
  { id: 'php-laravel', displayName: 'Laravel', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: 'vendor-only', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Composer tree blocked by CSP; artisan TCP server unsupported'], evidenceRef: 'src/services/orchestration/packageManager.ts' },
  { id: 'php-symfony', displayName: 'Symfony', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: 'vendor-only', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Composer downloads blocked by CSP; native extensions unsupported'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'php-slim', displayName: 'Slim', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: 'vendor-only', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['in-process-http'], limitations: ['Composer downloads blocked by CSP; vendor/ required'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },

  // Ruby (3)
  { id: 'rb-rails', displayName: 'Rails', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Native C gems (nokogiri, pg, sqlite3, puma) and POSIX fork unsupported'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'rb-sinatra', displayName: 'Sinatra', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: 'vendor-only', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['in-process-rack'], limitations: ['Bundler downloads blocked by CSP; vendor/ required'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'rb-hanami', displayName: 'Hanami', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Native gems and Bundler network installs unsupported'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },

  // .NET (2)
  { id: 'dotnet-blazor-wasm', displayName: 'Blazor WebAssembly', ecosystem: 'dotnet', runtimeId: 'dotnet-wasm', versionPin: `8.0.34 verified (${DOTNET_WASM_SUPPORTED_MAJORS.join(' / ')})`, status: 'precompiled-only', verificationMethod: 'browser-smoke', browsers: ['Chromium (opaque sandbox iframe)'], license: 'MIT', supportedFeatures: ['precompiled-execution', 'blazor-component-render', 'blazor-interaction', 'sri-sha256-384-512', 'manifest-validation'], limitations: ['Requires user-supplied published _framework/ bundle; no in-browser Roslyn/MSBuild source compilation; Chromium-verified on .NET 8.0.34 only'], evidenceRef: 'scripts/fx02-dotnet-browser-smoke.mjs' },
  { id: 'dotnet-razor-components', displayName: 'Razor Components', ecosystem: 'dotnet', runtimeId: 'dotnet-wasm', versionPin: `8.0.34 verified (${DOTNET_WASM_SUPPORTED_MAJORS.join(' / ')})`, status: 'precompiled-only', verificationMethod: 'browser-smoke', browsers: ['Chromium (opaque sandbox iframe)'], license: 'MIT', supportedFeatures: ['precompiled-client-render', 'event-binding', 'syntax-recognition'], limitations: ['Server-side Razor SSR unavailable; client-side Razor requires precompiled Blazor WASM publish output; no in-browser Razor compilation'], evidenceRef: 'scripts/fx02-dotnet-browser-smoke.mjs' },

  // R (5)
  { id: 'r-ggplot2', displayName: 'ggplot2', ecosystem: 'r', runtimeId: 'webr', versionPin: `4.0.3 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'plotting'], limitations: ['Requires repo.r-wasm.org allowlist; GPL R-core review required'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-dplyr', displayName: 'dplyr', ecosystem: 'r', runtimeId: 'webr', versionPin: `1.2.1 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'data-transform'], limitations: ['Requires repo.r-wasm.org allowlist; GPL R-core review required'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-tidyr', displayName: 'tidyr', ecosystem: 'r', runtimeId: 'webr', versionPin: `1.3.2 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'reshaping'], limitations: ['Requires repo.r-wasm.org allowlist; GPL R-core review required'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-readr', displayName: 'readr', ecosystem: 'r', runtimeId: 'webr', versionPin: `2.2.0 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'csv-io'], limitations: ['Requires repo.r-wasm.org allowlist; GPL R-core review required'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-shiny', displayName: 'Shiny', ecosystem: 'r', runtimeId: 'webr', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'GPL-3.0', supportedFeatures: [], limitations: ['Persistent Shiny HTTP/WebSocket server unsupported inside standard browser worker without Shinylive service-worker proxy'], evidenceRef: 'src/services/nativeRuntime/mr10Manifest.ts' },

  // Lua (2)
  { id: 'lua-pure-modules', displayName: 'Pure-Lua modules', ecosystem: 'lua', runtimeId: 'wasmoon', versionPin: `wasmoon@${WASMOON_VERSION} / fengari@${FENGARI_VERSION}`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['lua-5.4', 'lua-5.3', 'multi-file-require'], limitations: ['No LuaRocks network installs or native C modules'], evidenceRef: 'scripts/mr10-browser-smoke.mjs' },
  { id: 'lua-love2d', displayName: 'LÖVE / Love2D', ecosystem: 'lua', runtimeId: 'wasmoon', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'Zlib', supportedFeatures: [], limitations: ['Requires native SDL2/OpenGL/OpenAL runtime unavailable in standard Lua WASM workers'], evidenceRef: 'src/services/nativeRuntime/mr10Manifest.ts' },

  // Prolog (2)
  { id: 'prolog-swi-dcgs', displayName: 'SWI-Prolog DCGs', ecosystem: 'prolog', runtimeId: 'swi-prolog-wasm', versionPin: `swipl-wasm@${SWIPL_VERSION}`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'BSD-2-Clause', supportedFeatures: ['dcg-parsing', 'backtracking', 'prolog-queries'], limitations: ['No native foreign libraries'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'prolog-pengines', displayName: 'Pengines', ecosystem: 'prolog', runtimeId: 'swi-prolog-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-2-Clause', supportedFeatures: [], limitations: ['Requires multi-threaded HTTP Pengines server unsupported inside browser-only WASM'], evidenceRef: 'src/services/nativeRuntime/mr10Manifest.ts' },

  // Data (3)
  { id: 'data-drizzle-orm', displayName: 'Drizzle ORM', ecosystem: 'data', runtimeId: 'sqlite-wasm', versionPin: DRIZZLE_VERSION, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: DRIZZLE_LICENSE_SPDX, supportedFeatures: ['sqlite-proxy', 'pg-proxy'], limitations: ['No native TCP pool drivers'], evidenceRef: 'src/services/database/ormDrivers.ts' },
  { id: 'data-kysely', displayName: 'Kysely', ecosystem: 'data', runtimeId: 'sqlite-wasm', versionPin: KYSELY_VERSION, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: KYSELY_LICENSE_SPDX, supportedFeatures: ['typed-sql-builder'], limitations: ['Requires browser-local dialect adapter'], evidenceRef: 'src/services/database/ormDrivers.ts' },
  { id: 'data-arrow-parquet', displayName: 'Arrow / Parquet analytics', ecosystem: 'data', runtimeId: 'duckdb-wasm', versionPin: `duckdb-wasm@${DUCKDB_VERSION}`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: DUCKDB_LICENSE_SPDX, supportedFeatures: ['parquet-import', 'arrow-columnar', 'sql-analytics'], limitations: ['~34 MB lazy WASM download; bounded by browser memory'], evidenceRef: 'scripts/mr11-browser-db-smoke.mjs' },
];

// Additional implemented frameworks/handlers preserved separately from original 50
const ADDITIONAL_FRAMEWORK_ENTRIES: readonly FrameworkCompatibilityEntry[] = [
  { id: 'py-wsgi-stdlib', displayName: 'Python WSGI (PEP 3333)', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'PSF-2.0', supportedFeatures: ['in-process-http', 'html-preview', 'forms'], limitations: ['No TCP socket server'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-asgi-stdlib', displayName: 'Python ASGI (ASGI 3.0)', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'PSF-2.0', supportedFeatures: ['in-process-http', 'async-handler'], limitations: ['No uvicorn TCP sockets'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'php-stdlib', displayName: 'PHP 8.3.37 (MVC / PSR-4)', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: '3.1.68 (PHP 8.3.37)', status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'GPL-2.0-or-later AND PHP-3.01', supportedFeatures: ['in-process-http', 'forms', 'sessions', 'pdo-sqlite'], limitations: ['No TCP sockets or native extensions; GPL-2.0-or-later commercial review required'], evidenceRef: 'scripts/mr09-browser-php-wp-ruby-smoke.mjs' },
  { id: 'rb-rack-stdlib', displayName: 'Ruby Rack Handler', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: `${RUBY_WASM_VERSION} (Ruby 3.4)`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)', supportedFeatures: ['in-process-rack', 'html-json'], limitations: ['No Puma/WEBrick TCP sockets'], evidenceRef: 'scripts/mr09-browser-php-wp-ruby-smoke.mjs' },
  { id: 'db-sqlite-fts5', displayName: 'SQLite FTS5 / SQL Studio', ecosystem: 'database-orm', runtimeId: 'sqlite-wasm', versionPin: SQLITE_WASM_VERSION, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: SQLITE_LICENSE_SPDX, supportedFeatures: ['sql', 'transactions', 'snapshots', 'export'], limitations: ['Destructive SQL requires confirmation'], evidenceRef: 'scripts/mr11-browser-db-smoke.mjs' },
  { id: 'wasm-jq-filter', displayName: 'jq JSON Processor', ecosystem: 'wasm-misc', runtimeId: 'jq-wasm', versionPin: '3.0.0-jq-1.8.2 (jq 1.8.2)', status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['json-filter', 'flags-r-c-S'], limitations: ['Batch JSON processing only'], evidenceRef: 'src/services/nativeRuntime/adapters/jqWorkerAdapter.ts' },
  { id: 'wasm-wasmer-wasi-p1', displayName: 'Wasmer WASI Preview 1', ecosystem: 'wasm-misc', runtimeId: 'wasmer-js', versionPin: WASMER_SDK_VERSION, status: 'precompiled-only', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: WASMER_LICENSE_SPDX, supportedFeatures: ['wasi-preview1', 'abi-validation'], limitations: ['External Wasmer registry downloads blocked by CSP'], evidenceRef: 'scripts/mr10-browser-smoke.mjs' },
];

function fromToolchain(id: string): LanguageToolchainEntry {
  const t = TOOLCHAIN_CAPABILITY_MATRIX.find((e) => e.languageId === id);
  if (!t) {
    throw new Error(`Missing toolchain entry for "${id}"`);
  }
  return {
    languageId: t.languageId,
    displayName: t.displayName,
    fileExtensions: t.fileExtensions,
    editorSupport: t.editorSupport,
    sourceCompilation: t.sourceCompilation,
    artifactExecution: t.artifactExecution,
    debuggingSupport: t.debuggingSupport,
    toolchainPackage: t.compilerPackage ?? 'none',
    toolchainVersion: t.compilerVersion ?? 'n/a',
    license: t.license ?? 'n/a',
    limitations: t.limitations,
  };
}

// Exact 23 original PDF language roadmap entries
const ORIGINAL_23_LANGUAGES: readonly LanguageToolchainEntry[] = [
  { languageId: 'javascript', displayName: 'JavaScript', fileExtensions: ['.js', '.mjs', '.cjs', '.jsx'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'webcontainer / quickjs-emscripten-core', toolchainVersion: '1.6.4 / 0.32.0', license: 'MIT wrapper / Proprietary runtime; MIT', limitations: ['Native OS binaries unsupported; commercial WebContainer license required for SaaS.'] },
  { languageId: 'typescript', displayName: 'TypeScript', fileExtensions: ['.ts', '.mts', '.cts', '.tsx'], editorSupport: 'supported', sourceCompilation: 'verified-browser', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'typescript / esbuild-wasm', toolchainVersion: '^5.5.3 / 0.25.10', license: 'Apache-2.0 / MIT', limitations: ['No native Node addons inside WebContainer.'] },
  { languageId: 'python', displayName: 'Python', fileExtensions: ['.py'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'pyodide / micropython-wasm', toolchainVersion: `${PYODIDE_VERSION} / 1.29.0-6`, license: 'MPL-2.0 / MIT', limitations: ['No raw TCP sockets or native CPython wheels outside Pyodide lockfile.'] },
  { languageId: 'php', displayName: 'PHP', fileExtensions: ['.php', '.phtml'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: '@php-wasm/universal / @php-wasm/web-8-3', toolchainVersion: '3.1.68 (PHP 8.3.37)', license: 'GPL-2.0-or-later AND PHP-3.01', limitations: ['No Composer network installs or native extensions (ext-ffi, amqp); GPL-2.0-or-later review required.'] },
  { languageId: 'ruby', displayName: 'Ruby', fileExtensions: ['.rb', '.ru'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: '@ruby/wasm-wasi / @ruby/3.4-wasm-wasi', toolchainVersion: `${RUBY_WASM_VERSION} (Ruby 3.4)`, license: 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)', limitations: ['No Bundler network installs, POSIX forks, or native C gems.'] },
  fromToolchain('csharp'),
  fromToolchain('fsharp'),
  fromToolchain('vbnet'),
  { languageId: 'r', displayName: 'R', fileExtensions: ['.R', '.r'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'webR', toolchainVersion: WEBR_VERSION, license: 'MIT / GPL-2.0-or-later', limitations: ['Large initial WASM download (~18.6 MB); curated package repo only; GPL review required.'] },
  { languageId: 'lua', displayName: 'Lua', fileExtensions: ['.lua'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'wasmoon / fengari-web', toolchainVersion: `${WASMOON_VERSION} (5.4) / ${FENGARI_VERSION} (5.3)`, license: 'MIT', limitations: ['No LuaRocks network installs or native C modules.'] },
  { languageId: 'prolog', displayName: 'Prolog', fileExtensions: ['.pl', '.pro'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'swipl-wasm', toolchainVersion: SWIPL_VERSION, license: 'BSD-2-Clause', limitations: ['No native foreign libraries or Pengines server.'] },
  { languageId: 'sql', displayName: 'SQL', fileExtensions: ['.sql'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'sqlite-wasm / pglite / duckdb-wasm', toolchainVersion: `${SQLITE_WASM_VERSION} / 0.6.3 / ${DUCKDB_VERSION}`, license: 'Apache-2.0 AND Blessing / PostgreSQL / MIT', limitations: ['Embedded browser-local engines only; destructive SQL requires confirmation.'] },
  fromToolchain('rust'),
  fromToolchain('c'),
  fromToolchain('cpp'),
  fromToolchain('go'),
  fromToolchain('zig'),
  fromToolchain('kotlin'),
  fromToolchain('dart'),
  fromToolchain('swift'),
  fromToolchain('java'),
  fromToolchain('assemblyscript'),
  { languageId: 'cobol-fortran', displayName: 'COBOL / Fortran', fileExtensions: ['.cob', '.cbl', '.cpy', '.f90', '.f95', '.f03', '.f'], editorSupport: 'syntax-only', sourceCompilation: 'unsupported', artifactExecution: 'unsupported', debuggingSupport: 'none', toolchainPackage: 'none', toolchainVersion: 'n/a', license: 'n/a', limitations: ['No maintained npm/CDN browser WASM GnuCOBOL or gfortran/lfortran compiler available.'] },
];

// Additional toolchain entries preserved separately from original 23
const ADDITIONAL_LANGUAGE_ENTRIES: readonly LanguageToolchainEntry[] = [
  fromToolchain('wat'),
  fromToolchain('objc'),
  fromToolchain('tinygo'),
];

export function getCompatibilityMatrix(): CompatibilityMatrixSnapshot {
  const runtimes: RuntimeCompatibilityEntry[] = RUNTIME_DESCRIPTORS.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    version: r.version,
    supportLevel: r.supportLevel,
    browsers: r.browserRequirements.minBrowsers ?? DEFAULT_BROWSERS,
    license: r.license.spdx,
    commercialUseStatus: r.license.commercialUseStatus,
    verificationMethod: r.evidence.verificationMethod,
    evidenceRefs: r.evidence.evidenceRefs,
    limitations: r.limitations,
  }));

  return {
    version: COMPATIBILITY_MATRIX_VERSION,
    reviewedAt: COMPATIBILITY_REVIEW_DATE,
    runtimes,
    frameworks: [...JS_TS_FRAMEWORK_ENTRIES, ...ORIGINAL_NON_JS_FRAMEWORK_ENTRIES],
    languages: ORIGINAL_23_LANGUAGES,
    additionalFrameworks: ADDITIONAL_FRAMEWORK_ENTRIES,
    additionalLanguages: ADDITIONAL_LANGUAGE_ENTRIES,
  };
}

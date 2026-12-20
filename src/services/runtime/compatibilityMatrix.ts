import { JS_TS_ECOSYSTEM_MATRIX } from '../webcontainer/jsEcosystemDiagnostics';
import { TOOLCHAIN_CAPABILITY_MATRIX } from '../compiler/manifest';
import { RUNTIME_DESCRIPTORS } from './runtimeCatalog';
import {
  DRIZZLE_LICENSE_SPDX,
  DRIZZLE_VERSION,
  KYSELY_LICENSE_SPDX,
  KYSELY_VERSION,
  SQLITE_LICENSE_SPDX,
  SQLITE_WASM_VERSION,
} from '../database/manifest';
import {
  DOTNET_WASM_SUPPORTED_MAJORS,
  SWIPL_VERSION,
  WASMER_LICENSE_SPDX,
  WASMER_SDK_VERSION,
  WEBR_VERSION,
} from '../nativeRuntime/mr10Manifest';
import { PYODIDE_VERSION } from '../nativeRuntime/pythonEcosystem';
import { RUBY_WASM_VERSION } from '../nativeRuntime/phpWordPressRubyEcosystem';

/**
 * Central Versioned Compatibility Matrix (MR-14).
 *
 * Single source of truth covering:
 * - 17 runtime and embedded database engines
 * - 50 framework and library entries
 * - 23 language and toolchain roadmap entries
 *
 * Strictly zero heavy imports: reading this matrix never downloads or boots engines.
 */

export const COMPATIBILITY_MATRIX_VERSION = '2026.12.19-mr14' as const;
export const COMPATIBILITY_REVIEW_DATE = '2026-12-19' as const;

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
  ecosystem: 'js-ts' | 'python' | 'php' | 'ruby' | 'r' | 'database-orm' | 'dotnet' | 'wasm-misc';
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
  frameworks: readonly FrameworkCompatibilityEntry[];
  languages: readonly LanguageToolchainEntry[];
}

const DEFAULT_BROWSERS = ['Chromium (COOP/COEP)', 'Firefox (COOP/COEP)', 'Safari (COOP/COEP)'] as const;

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
        : 'reports/mr14-js-frameworks-browser.json'
      : 'src/services/webcontainer/jsEcosystemDiagnostics.ts',
}));

const EXTRA_FRAMEWORK_ENTRIES: readonly FrameworkCompatibilityEntry[] = [
  // Python (10)
  { id: 'py-wsgi-stdlib', displayName: 'Python WSGI (PEP 3333)', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'PSF-2.0', supportedFeatures: ['in-process-http', 'html-preview', 'forms'], limitations: ['No TCP socket server'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-asgi-stdlib', displayName: 'Python ASGI (ASGI 3.0)', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'PSF-2.0', supportedFeatures: ['in-process-http', 'async-handler'], limitations: ['No uvicorn TCP sockets'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-pytest', displayName: 'pytest', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['unit-tests', 'assertions'], limitations: ['No native subprocess plugins'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-numpy', displayName: 'NumPy', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['arrays', 'linear-algebra'], limitations: ['Lockfile-pinned wheel only'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-pandas', displayName: 'pandas', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['dataframes', 'csv-json'], limitations: ['Browser heap limits large datasets'], evidenceRef: 'scripts/mr08-browser-python-smoke.mjs' },
  { id: 'py-scipy', displayName: 'SciPy', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: ['scientific-compute'], limitations: ['Large WASM wheel download'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-matplotlib', displayName: 'Matplotlib', ecosystem: 'python', runtimeId: 'pyodide', versionPin: `pyodide@${PYODIDE_VERSION}`, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'PSF-based', supportedFeatures: ['static-plot-png-svg'], limitations: ['Non-interactive Agg backend only'], evidenceRef: 'src/services/nativeRuntime/pythonEcosystem.ts' },
  { id: 'py-flask', displayName: 'Flask', ecosystem: 'python', runtimeId: 'pyodide', versionPin: 'not-in-lockfile', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: [], limitations: ['Missing from Pyodide 0.27.8 lockfile; app.run() TCP sockets unsupported; PyPI blocked by CSP'], evidenceRef: 'src/services/orchestration/packageManager.ts' },
  { id: 'py-fastapi', displayName: 'FastAPI', ecosystem: 'python', runtimeId: 'pyodide', versionPin: 'not-in-lockfile', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Missing from Pyodide 0.27.8 lockfile; uvicorn TCP server and native deps unsupported'], evidenceRef: 'src/services/orchestration/packageManager.ts' },
  { id: 'py-django', displayName: 'Django', ecosystem: 'python', runtimeId: 'pyodide', versionPin: 'not-in-lockfile', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'BSD-3-Clause', supportedFeatures: [], limitations: ['runserver TCP sockets and native DB drivers unsupported in Pyodide'], evidenceRef: 'src/services/orchestration/packageManager.ts' },

  // PHP / WordPress (5)
  { id: 'php-stdlib', displayName: 'PHP 8.3 (MVC / PSR-4)', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: '8.3', status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'PHP-3.01', supportedFeatures: ['in-process-http', 'forms', 'sessions', 'pdo-sqlite'], limitations: ['No TCP sockets or native extensions'], evidenceRef: 'scripts/mr09-browser-php-wp-ruby-smoke.mjs' },
  { id: 'wordpress-67', displayName: 'WordPress 6.7 Playground', ecosystem: 'php', runtimeId: 'wordpress-playground', versionPin: '6.7 / 3.1.68', status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'GPL-2.0-or-later', supportedFeatures: ['sqlite-dropin', 'themes', 'plugins', 'blueprints'], limitations: ['No wp.org downloads or SMTP'], evidenceRef: 'scripts/mr09-browser-php-wp-ruby-smoke.mjs' },
  { id: 'php-slim', displayName: 'Slim 4', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: 'vendor-only', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['in-process-http'], limitations: ['Composer downloads blocked by CSP; vendor/ required'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'php-symfony', displayName: 'Symfony HttpKernel', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: 'vendor-only', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Composer downloads blocked by CSP; native extensions unsupported'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'php-laravel', displayName: 'Laravel', ecosystem: 'php', runtimeId: 'php-wasm', versionPin: 'vendor-only', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Composer tree blocked by CSP; artisan TCP server unsupported'], evidenceRef: 'src/services/orchestration/packageManager.ts' },

  // Ruby (4)
  { id: 'rb-rack-stdlib', displayName: 'Ruby Rack Handler', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: RUBY_WASM_VERSION, status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT / Ruby', supportedFeatures: ['in-process-rack', 'html-json'], limitations: ['No Puma/WEBrick TCP sockets'], evidenceRef: 'scripts/mr09-browser-php-wp-ruby-smoke.mjs' },
  { id: 'rb-sinatra', displayName: 'Sinatra', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: 'vendor-only', status: 'limited', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['in-process-rack'], limitations: ['Bundler downloads blocked by CSP; vendor/ required'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'rb-hanami', displayName: 'Hanami', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Native gems and Bundler network installs unsupported'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },
  { id: 'rb-rails', displayName: 'Ruby on Rails', ecosystem: 'ruby', runtimeId: 'ruby-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Native C gems (nokogiri, pg, sqlite3, puma) and POSIX fork unsupported'], evidenceRef: 'src/services/nativeRuntime/phpWordPressRubyEcosystem.ts' },

  // R (4)
  { id: 'r-ggplot2', displayName: 'ggplot2 (webR)', ecosystem: 'r', runtimeId: 'webr', versionPin: `4.0.3 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'plotting'], limitations: ['Requires repo.r-wasm.org allowlist'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-dplyr', displayName: 'dplyr (webR)', ecosystem: 'r', runtimeId: 'webr', versionPin: `1.2.1 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'data-transform'], limitations: ['Requires repo.r-wasm.org allowlist'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-tidyr', displayName: 'tidyr (webR)', ecosystem: 'r', runtimeId: 'webr', versionPin: `1.3.2 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'reshaping'], limitations: ['Requires repo.r-wasm.org allowlist'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
  { id: 'r-readr', displayName: 'readr (webR)', ecosystem: 'r', runtimeId: 'webr', versionPin: `2.2.0 (webR ${WEBR_VERSION})`, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['cdn-install', 'csv-io'], limitations: ['Requires repo.r-wasm.org allowlist'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },

  // Database / ORM (3)
  { id: 'orm-drizzle', displayName: 'Drizzle ORM (Proxy)', ecosystem: 'database-orm', runtimeId: 'sqlite-wasm', versionPin: DRIZZLE_VERSION, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: DRIZZLE_LICENSE_SPDX, supportedFeatures: ['sqlite-proxy', 'pg-proxy'], limitations: ['No native TCP pool drivers'], evidenceRef: 'src/services/database/ormDrivers.ts' },
  { id: 'orm-kysely', displayName: 'Kysely Query Builder', ecosystem: 'database-orm', runtimeId: 'sqlite-wasm', versionPin: KYSELY_VERSION, status: 'experimental', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: KYSELY_LICENSE_SPDX, supportedFeatures: ['typed-sql-builder'], limitations: ['Requires browser-local dialect adapter'], evidenceRef: 'src/services/database/ormDrivers.ts' },
  { id: 'db-sqlite-fts5', displayName: 'SQLite FTS5 / SQL Studio', ecosystem: 'database-orm', runtimeId: 'sqlite-wasm', versionPin: SQLITE_WASM_VERSION, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: SQLITE_LICENSE_SPDX, supportedFeatures: ['sql', 'transactions', 'snapshots', 'export'], limitations: ['Destructive SQL requires confirmation'], evidenceRef: 'scripts/mr11-browser-db-smoke.mjs' },

  // .NET (3)
  { id: 'dotnet-blazor-wasm', displayName: 'Blazor WebAssembly', ecosystem: 'dotnet', runtimeId: 'dotnet-wasm', versionPin: DOTNET_WASM_SUPPORTED_MAJORS.join(' / '), status: 'precompiled-only', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['manifest-validation', 'sri-check'], limitations: ['Requires user-supplied published _framework/ bundle; no in-browser Roslyn/MSBuild'], evidenceRef: 'src/services/nativeRuntime/adapters/dotnetWorkerAdapter.ts' },
  { id: 'dotnet-aspnet-core', displayName: 'ASP.NET Core Server', ecosystem: 'dotnet', runtimeId: 'dotnet-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Kestrel TCP server and native runtime unavailable in browser'], evidenceRef: 'src/services/compiler/manifest.ts' },
  { id: 'dotnet-maui', displayName: '.NET MAUI', ecosystem: 'dotnet', runtimeId: 'dotnet-wasm', versionPin: 'unsupported', status: 'unsupported', verificationMethod: 'manifest-audit', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: [], limitations: ['Native mobile/desktop toolchains unavailable in browser'], evidenceRef: 'src/services/compiler/manifest.ts' },

  // Misc / WASM (3)
  { id: 'wasm-jq-filter', displayName: 'jq JSON Processor', ecosystem: 'wasm-misc', runtimeId: 'jq-wasm', versionPin: '0.6.3', status: 'supported', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'MIT', supportedFeatures: ['json-filter', 'flags-r-c-S'], limitations: ['Batch JSON processing only'], evidenceRef: 'src/services/nativeRuntime/adapters/jqWorkerAdapter.ts' },
  { id: 'wasm-wasmer-wasi-p1', displayName: 'Wasmer WASI Preview 1', ecosystem: 'wasm-misc', runtimeId: 'wasmer-js', versionPin: WASMER_SDK_VERSION, status: 'precompiled-only', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: WASMER_LICENSE_SPDX, supportedFeatures: ['wasi-preview1', 'abi-validation'], limitations: ['External Wasmer registry downloads blocked by CSP'], evidenceRef: 'scripts/mr10-browser-smoke.mjs' },
  { id: 'wasm-swipl-clpfd', displayName: 'SWI-Prolog Logic Engine', ecosystem: 'wasm-misc', runtimeId: 'swi-prolog-wasm', versionPin: SWIPL_VERSION, status: 'experimental', verificationMethod: 'browser-smoke', browsers: DEFAULT_BROWSERS, license: 'BSD-2-Clause', supportedFeatures: ['prolog-queries', 'backtracking'], limitations: ['No native foreign libraries'], evidenceRef: 'scripts/mr13-browser-orchestration-smoke.mjs' },
];

const EXTRA_LANGUAGE_ENTRIES: readonly LanguageToolchainEntry[] = [
  { languageId: 'python', displayName: 'Python', fileExtensions: ['.py'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'pyodide / micropython-wasm', toolchainVersion: `${PYODIDE_VERSION} / 1.29.0-6`, license: 'MPL-2.0 / MIT', limitations: ['No raw TCP sockets or native CPython wheels outside Pyodide lockfile.'] },
  { languageId: 'php', displayName: 'PHP', fileExtensions: ['.php', '.phtml'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: '@php-wasm/web-8-3', toolchainVersion: '8.3', license: 'MIT / PHP-3.01', limitations: ['No Composer network installs or native extensions (ext-ffi, amqp).'] },
  { languageId: 'ruby', displayName: 'Ruby', fileExtensions: ['.rb', '.ru'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: '@ruby/3.4-wasm-wasi', toolchainVersion: RUBY_WASM_VERSION, license: 'MIT / Ruby', limitations: ['No Bundler network installs, POSIX forks, or native C gems.'] },
  { languageId: 'r', displayName: 'R', fileExtensions: ['.R', '.r'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'webR', toolchainVersion: WEBR_VERSION, license: 'MIT / GPL-2.0-or-later', limitations: ['Large initial WASM download (~18.6 MB); curated package repo only.'] },
  { languageId: 'lua', displayName: 'Lua', fileExtensions: ['.lua'], editorSupport: 'supported', sourceCompilation: 'interpreted', artifactExecution: 'verified-browser', debuggingSupport: 'diagnostics-only', toolchainPackage: 'wasmoon / fengari-web', toolchainVersion: '1.16.0 (5.4) / 0.1.4 (5.3)', license: 'MIT', limitations: ['No LuaRocks network installs or native C modules.'] },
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

  const languages: LanguageToolchainEntry[] = [
    ...TOOLCHAIN_CAPABILITY_MATRIX.map((t) => ({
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
    })),
    ...EXTRA_LANGUAGE_ENTRIES,
  ];

  return {
    version: COMPATIBILITY_MATRIX_VERSION,
    reviewedAt: COMPATIBILITY_REVIEW_DATE,
    runtimes,
    frameworks: [...JS_TS_FRAMEWORK_ENTRIES, ...EXTRA_FRAMEWORK_ENTRIES],
    languages,
  };
}

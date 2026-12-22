import type { ProjectFile } from '../../types/files';

/**
 * PHP, WordPress & Ruby Ecosystem Compatibility, Dependency Parsers & Diagnostics (MR-09).
 *
 * Pinned upstream metadata:
 * - PHP-WASM: @php-wasm/universal@3.1.68 + @php-wasm/web-8-3@3.1.68 (PHP 8.3.37, GPL-2.0-or-later AND PHP-3.01)
 * - WordPress Playground: @wp-playground/wordpress@3.1.68 (WP 6.7 + SQLite, SHA-256 verified, GPL-2.0-or-later)
 * - Ruby.wasm: @ruby/wasm-wasi@2.10.1 + @ruby/3.4-wasm-wasi@2.10.1 (MIT; CRuby BSD-2-Clause OR Ruby) + @bjorn3/browser_wasi_shim@0.4.2 (MIT OR Apache-2.0), SHA-256 verified
 *
 * Pure and passive: never boots runtimes, downloads assets, or falls back to remote cloud execution.
 */

export const RUBY_WASM_VERSION = '2.10.1' as const;
export const RUBY_STDLIB_VERSION = '3.4' as const;
export const RUBY_WASI_SHIM_VERSION = '0.4.2' as const;
export const RUBY_WASM_ESM_URL = `https://cdn.jsdelivr.net/npm/@ruby/wasm-wasi@${RUBY_WASM_VERSION}/+esm`;
export const RUBY_WASI_SHIM_URL = `https://cdn.jsdelivr.net/npm/@bjorn3/browser_wasi_shim@${RUBY_WASI_SHIM_VERSION}/+esm`;
export const RUBY_STDLIB_WASM_URL = `https://cdn.jsdelivr.net/npm/@ruby/3.4-wasm-wasi@${RUBY_WASM_VERSION}/dist/ruby+stdlib.wasm`;
export const RUBY_STDLIB_WASM_BYTES = 30_635_497;
export const RUBY_STDLIB_WASM_SHA256 = '4b814fc9d13505ea5b4c1f3bd3a7cc7ccca137f551196b9b21f0a7caf9cc5878';

export type EcosystemSupportTier = 'supported' | 'experimental' | 'limited' | 'unsupported';

export interface PhpWebFrameworkCompatibility {
  framework: 'php-stdlib' | 'slim' | 'laravel' | 'symfony' | 'wordpress';
  displayName: string;
  composerNetworkAllowed: false;
  socketServerSupported: false;
  sqliteSupported: boolean;
  status: EcosystemSupportTier;
  notes: string;
}

export const PHP_WEB_FRAMEWORK_MATRIX: readonly PhpWebFrameworkCompatibility[] = [
  {
    framework: 'php-stdlib',
    displayName: 'PHP 8.3 (Vanilla / PSR-4 MVC)',
    composerNetworkAllowed: false,
    socketServerSupported: false,
    sqliteSupported: true,
    status: 'supported',
    notes: 'Multi-file includes, PSR-4 autoloading, GET/POST routing, forms, cookies, sessions, CLI args/stdin, and PDO SQLite run in-process via PHPRequestHandler.',
  },
  {
    framework: 'wordpress',
    displayName: 'WordPress 6.7 Playground (SQLite)',
    composerNetworkAllowed: false,
    socketServerSupported: false,
    sqliteSupported: true,
    status: 'experimental',
    notes: 'SHA-256 verified WP 6.7 + SQLite drop-in. Local theme/plugin editing, blueprint activation, and SQLite snapshot export/import supported. Remote wp.org installs and SMTP disabled.',
  },
  {
    framework: 'slim',
    displayName: 'Slim 4 (Microframework)',
    composerNetworkAllowed: false,
    socketServerSupported: false,
    sqliteSupported: true,
    status: 'limited',
    notes: 'Pure-PHP PSR-7/PSR-15 routing & middleware work inside PHPRequestHandler when vendor/ is pre-bundled in the workspace; live Composer downloads are blocked by sandbox CSP.',
  },
  {
    framework: 'symfony',
    displayName: 'Symfony (HttpKernel)',
    composerNetworkAllowed: false,
    socketServerSupported: false,
    sqliteSupported: true,
    status: 'limited',
    notes: 'In-process HttpKernel handle(Request) works only with pre-bundled vendor/. Composer network installs, symfony CLI server, and native extensions (amqp, redis, intl ICU heavy locales) are unsupported.',
  },
  {
    framework: 'laravel',
    displayName: 'Laravel',
    composerNetworkAllowed: false,
    socketServerSupported: false,
    sqliteSupported: true,
    status: 'limited',
    notes: 'Full Laravel requires pre-bundled vendor/ (Composer network blocked by CSP) and SQLite database driver. Artisan serve TCP sockets, queues, Horizon, MySQL/Redis TCP, and proc_open are unsupported.',
  },
];

export interface RubyWebFrameworkCompatibility {
  framework: 'rack-stdlib' | 'sinatra' | 'hanami' | 'rails';
  displayName: string;
  bundlerNetworkAllowed: false;
  socketServerSupported: false;
  inProcessRackSupported: boolean;
  status: EcosystemSupportTier;
  notes: string;
}

export const RUBY_WEB_FRAMEWORK_MATRIX: readonly RubyWebFrameworkCompatibility[] = [
  {
    framework: 'rack-stdlib',
    displayName: 'Pure-Ruby Rack Handler',
    bundlerNetworkAllowed: false,
    socketServerSupported: false,
    inProcessRackSupported: true,
    status: 'supported',
    notes: 'Zero external gems required; Rack call(env) GET/POST routing and HTML/JSON preview run natively inside Ruby 3.4 WASM worker.',
  },
  {
    framework: 'sinatra',
    displayName: 'Sinatra',
    bundlerNetworkAllowed: false,
    socketServerSupported: false,
    inProcessRackSupported: true,
    status: 'limited',
    notes: 'Pure-Ruby Rack app dispatch is feasible only when sinatra/rack source files are vendored in the workspace. Bundler network installs and Puma/WEBrick TCP servers are unsupported.',
  },
  {
    framework: 'hanami',
    displayName: 'Hanami',
    bundlerNetworkAllowed: false,
    socketServerSupported: false,
    inProcessRackSupported: false,
    status: 'unsupported',
    notes: 'Requires Bundler network installs, native/DB adapters, and TCP server runtime unsupported in browser WASI.',
  },
  {
    framework: 'rails',
    displayName: 'Ruby on Rails',
    bundlerNetworkAllowed: false,
    socketServerSupported: false,
    inProcessRackSupported: false,
    status: 'unsupported',
    notes: 'Requires native C gems (nokogiri, pg, sqlite3, bootsnap, puma), POSIX forks, raw TCP sockets, and Bundler network installs unavailable in browser WASI.',
  },
];

const PHP_INCOMPATIBLE_EXTS: Readonly<Record<string, string>> = {
  'ext-ffi': 'FFI native C library loading is unsupported in PHP-WASM.',
  'ext-pcntl': 'POSIX process control/forking is unsupported in browser WASM.',
  'ext-posix': 'POSIX OS syscalls are unsupported in browser WASM.',
  'ext-sockets': 'Raw TCP/UDP sockets are unsupported in browser WASM.',
  'ext-swoole': 'Native Swoole coroutine/socket extension is unsupported in PHP-WASM.',
  'ext-grpc': 'Native gRPC extension is unsupported in PHP-WASM.',
  'ext-mongodb': 'Native MongoDB extension & TCP sockets are unsupported in PHP-WASM.',
  'ext-redis': 'Native Redis extension & TCP sockets are unsupported in PHP-WASM.',
  'ext-imagick': 'Native ImageMagick C library is unsupported in PHP-WASM.',
  'ext-xdebug': 'Native Xdebug profiler/debugger is unsupported in PHP-WASM.',
};

const RUBY_NATIVE_GEMS: Readonly<Record<string, string>> = {
  nokogiri: 'Uses native C libxml2/libxslt extensions unsupported in Ruby.wasm.',
  pg: 'Uses native libpq C extension and TCP sockets.',
  mysql2: 'Uses native MySQL C client and TCP sockets.',
  sqlite3: 'Uses native sqlite3 C extension.',
  bcrypt: 'Uses native C extension.',
  ffi: 'Native FFI library loading unsupported in WASI.',
  puma: 'Uses native C parser, threads, and TCP sockets.',
  unicorn: 'Uses POSIX fork() and TCP sockets.',
  thin: 'Uses native EventMachine C extension and TCP sockets.',
  bootsnap: 'Uses native C bytecode cache extension.',
  eventmachine: 'Uses native C++ event loop and raw sockets.',
  grpc: 'Uses native C++ gRPC core and raw TCP/HTTP2 sockets.',
  oj: 'Uses native C JSON parser extension (use stdlib JSON instead).',
  rmagick: 'Uses native ImageMagick C library.',
  sassc: 'Uses native libsass C++ extension.',
  rails: 'Depends on native C gems, POSIX forks, and raw sockets unsupported in browser WASI.',
};

export interface ParsedComposerResult {
  hasComposer: boolean;
  name?: string;
  require: Record<string, string>;
  requireDev: Record<string, string>;
  psr4: Record<string, string>;
  incompatibleExtensions: Array<{ ext: string; reason: string }>;
  warnings: string[];
}

export function parseComposerJson(files: ProjectFile[]): ParsedComposerResult {
  const file = (files || []).find((f) => (f.path || '').replace(/^\/+/, '').toLowerCase() === 'composer.json');
  if (!file?.content) {
    return { hasComposer: false, require: {}, requireDev: {}, psr4: {}, incompatibleExtensions: [], warnings: [] };
  }
  try {
    const parsed = JSON.parse(file.content) as {
      name?: unknown;
      require?: Record<string, unknown>;
      'require-dev'?: Record<string, unknown>;
      autoload?: { 'psr-4'?: Record<string, unknown> };
    };
    const toStrMap = (obj?: Record<string, unknown>): Record<string, string> => {
      const out: Record<string, string> = {};
      if (!obj || typeof obj !== 'object') return out;
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    };
    const req = toStrMap(parsed.require);
    const reqDev = toStrMap(parsed['require-dev']);
    const psr4 = toStrMap(parsed.autoload?.['psr-4']);
    const incompatibleExtensions: Array<{ ext: string; reason: string }> = [];
    const warnings: string[] = [];

    for (const key of [...Object.keys(req), ...Object.keys(reqDev)]) {
      const lower = key.toLowerCase();
      if (lower in PHP_INCOMPATIBLE_EXTS) {
        incompatibleExtensions.push({ ext: key, reason: PHP_INCOMPATIBLE_EXTS[lower] });
      }
    }
    if (Object.keys(req).some((k) => k.includes('/'))) {
      warnings.push('Composer network installs are disabled by the sandbox CSP; commit/vendor pure-PHP packages into vendor/ to run them inside PHP-WASM.');
    }
    return {
      hasComposer: true,
      name: typeof parsed.name === 'string' ? parsed.name : undefined,
      require: req,
      requireDev: reqDev,
      psr4,
      incompatibleExtensions,
      warnings,
    };
  } catch (err) {
    return {
      hasComposer: true,
      require: {},
      requireDev: {},
      psr4: {},
      incompatibleExtensions: [],
      warnings: [`Malformed composer.json: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
}

export interface ParsedGemfileEntry {
  name: string;
  specifier: string;
  status: 'incompatible-native' | 'bundler-blocked-csp';
  reason: string;
}

export function parseGemfile(files: ProjectFile[]): ParsedGemfileEntry[] {
  const file = (files || []).find((f) => {
    const base = (f.path || '').replace(/^\/+/, '').split('/').pop()?.toLowerCase() || '';
    return base === 'gemfile';
  });
  if (!file?.content) return [];
  const entries: ParsedGemfileEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of file.content.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line.startsWith('gem ')) continue;
    const m = /^gem\s+['"]([A-Za-z0-9._-]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/.exec(line);
    if (!m) continue;
    const name = m[1].trim();
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const specifier = m[2]?.trim() || '*';
    if (key in RUBY_NATIVE_GEMS) {
      entries.push({ name, specifier, status: 'incompatible-native', reason: RUBY_NATIVE_GEMS[key] });
    } else {
      entries.push({
        name,
        specifier,
        status: 'bundler-blocked-csp',
        reason: 'Live Bundler/RubyGems network downloads are blocked by sandbox CSP. Vendor pure-Ruby gem lib/ directories into vendor/ to load them offline.',
      });
    }
  }
  return entries;
}

export interface WordPressExtensionInventory {
  plugins: string[];
  themes: string[];
  blueprintSiteTitle?: string;
  blueprintPlugin?: string;
  blueprintTheme?: string;
  warnings: string[];
}

export function inspectWordPressWorkspace(files: ProjectFile[]): WordPressExtensionInventory {
  const pluginSet = new Set<string>();
  const themeSet = new Set<string>();
  const warnings: string[] = [];
  let blueprintSiteTitle: string | undefined;
  let blueprintPlugin: string | undefined;
  let blueprintTheme: string | undefined;

  for (const f of files || []) {
    const clean = (f.path || '').replace(/^\/+/, '');
    const pMatch = /^wp-content\/plugins\/([^/]+)\//i.exec(clean);
    if (pMatch) pluginSet.add(pMatch[1]);
    const tMatch = /^wp-content\/themes\/([^/]+)\//i.exec(clean);
    if (tMatch) themeSet.add(tMatch[1]);
    if (clean.toLowerCase() === 'blueprint.json' && f.content) {
      try {
        const bp = JSON.parse(f.content) as Record<string, unknown>;
        if (typeof bp.siteTitle === 'string') blueprintSiteTitle = bp.siteTitle;
        if (typeof bp.activatePlugin === 'string') {
          if (bp.activatePlugin.includes('..') || bp.activatePlugin.startsWith('/')) {
            warnings.push(`Rejected unsafe activatePlugin path in blueprint.json: ${bp.activatePlugin}`);
          } else {
            blueprintPlugin = bp.activatePlugin;
          }
        }
        if (typeof bp.activateTheme === 'string') {
          if (bp.activateTheme.includes('..') || bp.activateTheme.startsWith('/')) {
            warnings.push(`Rejected unsafe activateTheme path in blueprint.json: ${bp.activateTheme}`);
          } else {
            blueprintTheme = bp.activateTheme;
          }
        }
        if (Array.isArray(bp.steps)) {
          for (const step of bp.steps) {
            const s = step as { pluginZipFile?: { resource?: string }; themeZipFile?: { resource?: string } };
            if (s?.pluginZipFile?.resource === 'url' || s?.themeZipFile?.resource === 'url') {
              warnings.push('Remote blueprint URL plugin/theme installation is blocked unless explicitly trusted and allowlisted.');
            }
          }
        }
      } catch (err) {
        warnings.push(`Invalid blueprint.json: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  return {
    plugins: Array.from(pluginSet).sort(),
    themes: Array.from(themeSet).sort(),
    blueprintSiteTitle,
    blueprintPlugin,
    blueprintTheme,
    warnings,
  };
}

export interface RuntimeDiagnostic {
  category: string;
  title: string;
  message: string;
  remediation: string;
}

export function diagnosePhpOutput(stderr: string): RuntimeDiagnostic | null {
  if (!stderr) return null;
  if (/Parse error:/i.test(stderr)) {
    return { category: 'syntax_error', title: 'PHP Parse Error', message: 'PHP 8.3 failed to parse syntax.', remediation: 'Check the file and line number in the error output.' };
  }
  if (/Class ['"].*['"] not found/i.test(stderr)) {
    return { category: 'autoload_error', title: 'PHP Class Not Found', message: 'Required class was not loaded or registered via PSR-4 autoloading.', remediation: 'Ensure require_once or vendor/autoload.php maps the namespace correctly.' };
  }
  if (/PDOException.*(?:Connection refused|No such file|SQLSTATE\[HY000\])/i.test(stderr)) {
    return { category: 'database_error', title: 'PHP Database Error', message: 'External MySQL/PostgreSQL TCP sockets are unavailable in PHP-WASM.', remediation: 'Use PDO SQLite (`sqlite:/www/app.sqlite` or `sqlite::memory:`).' };
  }
  if (/Call to undefined function (?:proc_open|shell_exec|exec|system|pcntl_|socket_)/i.test(stderr)) {
    return { category: 'unsupported_os_function', title: 'Unsupported OS/Socket PHP Function', message: 'Process execution and raw socket functions are disabled in browser WASM.', remediation: 'Refactor to pure-PHP in-process logic.' };
  }
  if (/Fatal error:/i.test(stderr)) {
    return { category: 'fatal_error', title: 'PHP Fatal Error', message: 'Execution aborted due to a fatal runtime error.', remediation: 'Inspect the stack trace and line number above.' };
  }
  return null;
}

export function diagnoseRubyOutput(stderr: string): RuntimeDiagnostic | null {
  if (!stderr) return null;
  if (/SyntaxError/i.test(stderr)) {
    return { category: 'syntax_error', title: 'Ruby Syntax Error', message: 'Ruby 3.4 failed to parse the source file.', remediation: 'Check the line number and syntax token in the traceback.' };
  }
  if (/LoadError.*cannot load such file -- ([^\s\n]+)/i.test(stderr)) {
    const m = /cannot load such file -- ([^\s\n]+)/i.exec(stderr);
    const mod = m?.[1] || '';
    const key = mod.split('/')[0].toLowerCase();
    if (key in RUBY_NATIVE_GEMS) {
      return { category: 'native_gem_unsupported', title: `Native Ruby Gem Unsupported: ${key}`, message: RUBY_NATIVE_GEMS[key], remediation: 'Use Ruby stdlib or a pure-Ruby alternative.' };
    }
    return { category: 'load_error', title: `Ruby LoadError: ${mod}`, message: 'Module or gem was not found in the workspace $LOAD_PATH.', remediation: 'Use require_relative for local files or vendor pure-Ruby gems under vendor/.' };
  }
  if (/NotImplementedError.*fork|Errno::ECONNREFUSED|SocketError/i.test(stderr)) {
    return { category: 'socket_or_process_unsupported', title: 'OS Process or Socket Unsupported in Ruby.wasm', message: 'Browser WASI cannot fork processes or bind TCP server sockets.', remediation: 'Use pure-Ruby Rack in-process handler mode instead of Puma/WEBrick.' };
  }
  if (/(?:NameError|NoMethodError|RuntimeError|ArgumentError|TypeError|ZeroDivisionError)/i.test(stderr)) {
    return { category: 'runtime_error', title: 'Ruby Runtime Exception', message: 'Unhandled Ruby exception raised during execution.', remediation: 'Inspect the backtrace above.' };
  }
  return null;
}

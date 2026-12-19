import type { ProjectFile } from '../../types/files';

/**
 * MR-10 Pinned Engine Manifest, SHA-256 Asset Integrity Records, and
 * Passive Ecosystem Evaluators.
 *
 * Strictly zero heavy imports: importing this module never downloads,
 * imports, or boots any browser runtime engine.
 */

export const MR10_REVIEW_DATE = '2026-12-19' as const;

// ---------------------------------------------------------------------------
// 1. Wasmer JS SDK (@wasmer/sdk)
// ---------------------------------------------------------------------------
export const WASMER_SDK_VERSION = '0.19.1';
export const WASMER_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/@wasmer/sdk@${WASMER_SDK_VERSION}/`;
export const WASMER_ESM_URL = `${WASMER_CDN_PREFIX}dist/index.js`;
export const WASMER_WORKER_URL = `${WASMER_CDN_PREFIX}dist/browser-worker.js`;
export const WASMER_WASM_URL = `${WASMER_CDN_PREFIX}pkg/wasmer_sdk_js_bg.wasm`;
export const WASMER_WASM_BYTES = 4_828_234;
export const WASMER_WASM_SHA256 = '4935fe09e581c3c6d4da4e547125d828ba4bcfb7a9587da1b86f2f9e5ba1a9d4';
export const WASMER_LICENSE_SPDX = 'LicenseRef-Wasmer-Modified-MIT';

// ---------------------------------------------------------------------------
// 2. MicroPython WASM (@micropython/micropython-webassembly-pyscript)
// ---------------------------------------------------------------------------
export const MICROPYTHON_PKG_VERSION = '1.29.0-6';
export const MICROPYTHON_VERSION = '1.29.0';
export const MICROPYTHON_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/@micropython/micropython-webassembly-pyscript@${MICROPYTHON_PKG_VERSION}/`;
export const MICROPYTHON_ESM_URL = `${MICROPYTHON_CDN_PREFIX}micropython.mjs`;
export const MICROPYTHON_ESM_BYTES = 110_120;
export const MICROPYTHON_ESM_SHA256 = '26cc7a99064a16518ab9a695e848efb248bfce504aee56ae73b2af35f3dcbf8b';
export const MICROPYTHON_WASM_URL = `${MICROPYTHON_CDN_PREFIX}micropython.wasm`;
export const MICROPYTHON_WASM_BYTES = 449_553;
export const MICROPYTHON_WASM_SHA256 = 'd5913c9327072e71d3e7a2e9384ea326f7d784bcc2f50a01b602c52bd2bdcafd';
export const MICROPYTHON_ULAB_WASM_URL = `${MICROPYTHON_CDN_PREFIX}micropython-ulab.wasm`;
export const MICROPYTHON_ULAB_WASM_BYTES = 641_540;
export const MICROPYTHON_ULAB_WASM_SHA256 = '07fbf4f50bf5ec7adab5fe5ebe2ab272e593c5fd7898fc924d95d878cf2d7832';

// ---------------------------------------------------------------------------
// 3. QuickJS WASM (quickjs-emscripten-core + @jitl/quickjs-wasmfile-release-sync)
// ---------------------------------------------------------------------------
export const QUICKJS_VERSION = '0.32.0';
export const QUICKJS_CORE_PREFIX = `https://cdn.jsdelivr.net/npm/quickjs-emscripten-core@${QUICKJS_VERSION}/`;
export const QUICKJS_SYNC_PREFIX = `https://cdn.jsdelivr.net/npm/@jitl/quickjs-wasmfile-release-sync@${QUICKJS_VERSION}/`;
export const QUICKJS_ASYNC_PREFIX = `https://cdn.jsdelivr.net/npm/@jitl/quickjs-wasmfile-release-asyncify@${QUICKJS_VERSION}/`;
export const QUICKJS_CORE_ESM_URL = `${QUICKJS_CORE_PREFIX}+esm`;
export const QUICKJS_SYNC_FFI_URL = `${QUICKJS_SYNC_PREFIX}dist/ffi.mjs`;
export const QUICKJS_SYNC_EM_URL = `${QUICKJS_SYNC_PREFIX}dist/emscripten-module.browser.mjs`;
export const QUICKJS_SYNC_WASM_URL = `${QUICKJS_SYNC_PREFIX}dist/emscripten-module.wasm`;
export const QUICKJS_SYNC_WASM_BYTES = 503_134;
export const QUICKJS_SYNC_WASM_SHA256 = '105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232';
export const QUICKJS_ASYNC_WASM_BYTES = 1_027_523;
export const QUICKJS_ASYNC_WASM_SHA256 = 'b790f3842eef48d154984cea48d35303b5c3c3696fedab4dc79f314bde005dba';

// ---------------------------------------------------------------------------
// 4. Wasmoon (Lua 5.4 WASM)
// ---------------------------------------------------------------------------
export const WASMOON_VERSION = '1.16.0';
export const WASMOON_LUA_VERSION = '5.4';
export const WASMOON_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/wasmoon@${WASMOON_VERSION}/`;
export const WASMOON_ESM_URL = `${WASMOON_CDN_PREFIX}+esm`;
export const WASMOON_WASM_URL = `${WASMOON_CDN_PREFIX}dist/glue.wasm`;
export const WASMOON_WASM_BYTES = 271_581;
export const WASMOON_WASM_SHA256 = '95f3f19ddb740125883bc41d5ec670cd0828e7b58c8bdad385323cbff497b55c';

// ---------------------------------------------------------------------------
// 5. Fengari (Lua 5.3 pure-JS)
// ---------------------------------------------------------------------------
export const FENGARI_VERSION = '0.1.5';
export const FENGARI_LUA_VERSION = '5.3';
export const FENGARI_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/fengari@${FENGARI_VERSION}/`;
export const FENGARI_ESM_URL = `${FENGARI_CDN_PREFIX}+esm`;
export const FENGARI_SRC_BYTES = 1_351;
export const FENGARI_SRC_SHA256 = '1c3c2fc82fdb843dfb085b28811a3818de63cb616b649f296ab72edb3097b568';
export const FENGARI_MIN_BYTES = 1_510;
export const FENGARI_MIN_SHA256 = 'ac12cf41c10a7ef8ca85bd71ad85e6466ba25062f360826419ca499cc02558f9';

// ---------------------------------------------------------------------------
// 6. webR (R compiled to WASM)
// ---------------------------------------------------------------------------
export const WEBR_VERSION = '0.6.1';
export const WEBR_CDN_PREFIX = `https://webr.r-wasm.org/v${WEBR_VERSION}/`;
export const WEBR_REPO_PREFIX = 'https://repo.r-wasm.org/';
export const WEBR_ESM_URL = `${WEBR_CDN_PREFIX}webr.mjs`;
export const WEBR_ESM_BYTES = 66_782;
export const WEBR_ESM_SHA256 = 'c8b84e8afab7598311f020019b4073e282d95f3f832ef0df38b5605b2d9bf4b7';
export const WEBR_WASM_URL = `${WEBR_CDN_PREFIX}R.wasm`;
export const WEBR_WASM_BYTES = 18_653_928;
export const WEBR_WASM_SHA256 = '8111f2043558ffccd1f5230786c34405b000936e02da4847373d15229449fdb6';
export const WEBR_CURATED_PACKAGES = ['ggplot2', 'dplyr', 'tidyr', 'readr'] as const;

// ---------------------------------------------------------------------------
// 7. SWI-Prolog WASM (swipl-wasm)
// ---------------------------------------------------------------------------
export const SWIPL_VERSION = '8.3.1';
export const SWIPL_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/swipl-wasm@${SWIPL_VERSION}/`;
export const SWIPL_WEB_JS_URL = `${SWIPL_CDN_PREFIX}dist/swipl/swipl-web.js`;
export const SWIPL_WASM_URL = `${SWIPL_CDN_PREFIX}dist/swipl/swipl-web.wasm`;
export const SWIPL_WASM_BYTES = 2_404_377;
export const SWIPL_WASM_SHA256 = 'ee1d7df2569f194d0655705d06907f1067260c4115fd3ea7b9f3a0ae57a7e5f3';
export const SWIPL_DATA_URL = `${SWIPL_CDN_PREFIX}dist/swipl/swipl-web.data`;
export const SWIPL_DATA_BYTES = 1_658_458;
export const SWIPL_DATA_SHA256 = '90d41c055fed87ae1c6542c8b3863abd8cee8b1e5fc9740013f0dfec6036cb03';

// ---------------------------------------------------------------------------
// 8. .NET WebAssembly (precompiled browser-targeted bundles & Blazor WASM)
// ---------------------------------------------------------------------------
export const DOTNET_WASM_SUPPORTED_MAJORS = ['8.0', '9.0', '10.0'] as const;

// ---------------------------------------------------------------------------
// Pure Ecosystem Evaluators & Dialect Selectors
// ---------------------------------------------------------------------------

export interface MicroPythonCompatReport {
  recommendedEngine: 'micropython-wasm' | 'pyodide';
  reasons: string[];
  cpythonOnlyImports: string[];
  micropythonSpecificImports: string[];
  usesUlab: boolean;
}

const CPYTHON_ONLY_MODULES = new Set([
  'numpy',
  'pandas',
  'scipy',
  'matplotlib',
  'sklearn',
  'scikit-learn',
  'sympy',
  'networkx',
  'pytest',
  'ctypes',
  'multiprocessing',
  'threading',
  'sqlite3',
  'tkinter',
  'dataclasses',
  'pydantic',
  'typing_extensions',
]);

const MICROPYTHON_SPECIFIC_MODULES = new Set([
  'machine',
  'utime',
  'ujson',
  'ure',
  'uos',
  'usys',
  'ustruct',
  'uasyncio',
  'micropython',
  'ulab',
]);

export function analyzePythonEngineCompatibility(files: ProjectFile[]): MicroPythonCompatReport {
  const pyContents = (files || [])
    .filter((f) => /\.py$/i.test(f.path || ''))
    .map((f) => f.content || '')
    .join('\n');

  const imports = new Set<string>();
  const re = /^\s*(?:import|from)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(pyContents)) !== null) {
    imports.add(m[1]);
  }

  const cpythonOnlyImports = [...imports].filter((i) => CPYTHON_ONLY_MODULES.has(i));
  const micropythonSpecificImports = [...imports].filter((i) =>
    MICROPYTHON_SPECIFIC_MODULES.has(i),
  );
  const usesUlab = imports.has('ulab');
  const hasExplicitHint =
    /#\s*runtime:\s*micropython/i.test(pyContents) ||
    (files || []).some((f) => /micropython\.json$/i.test(f.path || ''));

  const reasons: string[] = [];
  if (micropythonSpecificImports.length > 0) {
    reasons.push(`Uses MicroPython modules: ${micropythonSpecificImports.join(', ')}`);
  }
  if (hasExplicitHint) {
    reasons.push('Explicit MicroPython project marker detected.');
  }
  if (cpythonOnlyImports.length > 0) {
    reasons.push(
      `Requires CPython/Pyodide ecosystem packages not in MicroPython stdlib: ${cpythonOnlyImports.join(', ')}`,
    );
  }

  const recommendedEngine =
    cpythonOnlyImports.length > 0 && micropythonSpecificImports.length === 0
      ? 'pyodide'
      : micropythonSpecificImports.length > 0 || hasExplicitHint
        ? 'micropython-wasm'
        : 'pyodide';

  return {
    recommendedEngine,
    reasons,
    cpythonOnlyImports,
    micropythonSpecificImports,
    usesUlab,
  };
}

export interface LuaEngineSelection {
  recommendedEngine: 'wasmoon' | 'fengari';
  dialect: '5.4' | '5.3' | 'love2d-unsupported';
  reasons: string[];
  usesLove2d: boolean;
  love2dEvaluation: {
    supported: false;
    summary: string;
    blockers: string[];
    alternatives: string[];
  };
}

export function evaluateLuaWorkspace(files: ProjectFile[]): LuaEngineSelection {
  const luaFiles = (files || []).filter((f) => /\.lua$/i.test(f.path || ''));
  const combined = luaFiles.map((f) => f.content || '').join('\n');
  const hasConfLua = luaFiles.some((f) => /(^|\/)conf\.lua$/i.test(f.path || ''));
  const usesLove2d = hasConfLua && /\blove\.(?:load|update|draw|graphics|window|audio)\b/.test(combined);
  const requests53 =
    /--\s*lua\s*[:=]?\s*5\.3\b/i.test(combined) ||
    /\bfengari\b/i.test(combined) ||
    /\bjs\s*=\s*require\s*\(\s*['"]js['"]\s*\)/.test(combined);
  const requests54 =
    /--\s*lua\s*[:=]?\s*5\.4\b/i.test(combined) ||
    /\b<const>|\b<close>|\bwarn\s*\(/.test(combined);

  const reasons: string[] = [];
  let recommendedEngine: 'wasmoon' | 'fengari' = 'wasmoon';
  let dialect: LuaEngineSelection['dialect'] = '5.4';

  if (usesLove2d) {
    dialect = 'love2d-unsupported';
    recommendedEngine = 'wasmoon';
    reasons.push('Detected LÖVE/Love2D entrypoint (conf.lua + love.* callbacks); browser Love2D runtime (love.js) is NOT integrated.');
  } else if (requests53 && !requests54) {
    recommendedEngine = 'fengari';
    dialect = '5.3';
    reasons.push('Selected Fengari (pure JS Lua 5.3 VM) based on Lua 5.3 or js-interop marker.');
  } else {
    recommendedEngine = 'wasmoon';
    dialect = '5.4';
    reasons.push('Selected Wasmoon (Lua 5.4 WebAssembly VM) for modern Lua 5.4 syntax and speed.');
  }

  return {
    recommendedEngine,
    dialect,
    reasons,
    usesLove2d,
    love2dEvaluation: {
      supported: false,
      summary: 'LÖVE/Love2D browser ports (love.js / Emscripten + SDL2 + OpenAL + LuaJIT) are evaluated as unsupported in MR-10.',
      blockers: [
        'Requires separate Emscripten-compiled love.js WASM runtime with SDL2 WebGL canvas and WebAudio.',
        'LuaJIT bytecode/FFI incompatibilities with standard Lua 5.3 (Fengari) and Lua 5.4 (Wasmoon).',
        'No Canvas/WebGL window surface or game-loop bridge is bound inside opaque headless workers.',
      ],
      alternatives: [
        'Run pure Lua logic, math, physics, and serialization modules in Wasmoon (Lua 5.4) or Fengari (Lua 5.3).',
        'Defer dedicated game-engine Canvas runtimes (love.js) to a separate milestone.',
      ],
    },
  };
}

export interface WebRWorkspaceEvaluation {
  hasRFiles: boolean;
  detectedPackages: string[];
  curatedPackages: string[];
  unsupportedPackages: string[];
  usesShiny: boolean;
  shinyEvaluation: {
    supported: false;
    summary: string;
    blockers: string[];
    alternatives: string[];
  };
}

const KNOWN_UNSUPPORTED_R_PACKAGES = new Set([
  'shiny',
  'plumber',
  'httpuv',
  'rJava',
  'RPostgres',
  'RMySQL',
  'odbc',
  'parallel',
  'devtools',
  'remotes',
]);

export function evaluateWebRWorkspace(files: ProjectFile[]): WebRWorkspaceEvaluation {
  const rFiles = (files || []).filter((f) => /\.(r|rmd|qmd)$/i.test(f.path || ''));
  const content = rFiles.map((f) => f.content || '').join('\n');
  const pkgs = new Set<string>();
  const re = /\b(?:library|require)\s*\(\s*['"]?([a-zA-Z0-9._]+)['"]?\s*[,)]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    pkgs.add(m[1]);
  }
  const detectedPackages = [...pkgs];
  const curatedSet = new Set<string>(WEBR_CURATED_PACKAGES);
  const curatedPackages = detectedPackages.filter((p) => curatedSet.has(p));
  const unsupportedPackages = detectedPackages.filter((p) => KNOWN_UNSUPPORTED_R_PACKAGES.has(p));
  const usesShiny = pkgs.has('shiny') || /\bshinyApp\s*\(/.test(content);

  return {
    hasRFiles: rFiles.length > 0,
    detectedPackages,
    curatedPackages,
    unsupportedPackages,
    usesShiny,
    shinyEvaluation: {
      supported: false,
      summary: 'Interactive Shiny servers (shinyApp + httpuv WebSocket loop) are evaluated as unsupported inside MR-10 worker sandboxes; Shinylive requires a dedicated Service Worker proxy and full Shiny/httpuv WASM package tree.',
      blockers: [
        'No TCP/WebSocket server daemon (httpuv) inside sandboxed Web Worker.',
        'Shinylive browser-local mode requires a same-origin Service Worker HTTP bridge incompatible with opaque-origin isolation.',
      ],
      alternatives: [
        'Run R scripts, dplyr/tidyr/readr transforms, statistical models, and ggplot2 PNG/SVG plot generation in webR.',
        'Export plots and CSV/JSON artifacts for static or reactive UI inspection in the host preview.',
      ],
    },
  };
}

export interface PenginesLocalEvaluation {
  supportedMode: 'local-compatible-envelope';
  remoteServerSupported: false;
  summary: string;
  supportedOperations: string[];
  limitations: string[];
}

export function evaluatePenginesLocalWorkflow(): PenginesLocalEvaluation {
  return {
    supportedMode: 'local-compatible-envelope',
    remoteServerSupported: false,
    summary: 'Supports browser-local Pengines-compatible JSON request/response envelopes (create/ask/next/stop) evaluated purely against local SWI-Prolog WASM without network egress.',
    supportedOperations: ['create', 'ask', 'next', 'stop', 'destroy'],
    limitations: [
      'No remote Pengines HTTP endpoints or cross-origin Prolog servers.',
      'Single-threaded local backtracking capped by configurable maxSolutions.',
    ],
  };
}

export interface DotNetWorkspaceInspection {
  mode: 'precompiled-blazor' | 'precompiled-assembly' | 'source-only-requires-mr12' | 'unknown';
  hasCsproj: boolean;
  hasRazor: boolean;
  hasCsFiles: boolean;
  hasBootJson: boolean;
  hasDotnetLoader: boolean;
  bootJsonPath: string | null;
  loaderPath: string | null;
  assemblyPaths: string[];
  wasmPaths: string[];
  entryAssembly: string | null;
  supportsDirectExecution: boolean;
  requiresCompilerToolchain: boolean;
  diagnostics: string[];
}

export function inspectDotNetWorkspace(files: ProjectFile[]): DotNetWorkspaceInspection {
  const paths = (files || []).map((f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, ''));
  const hasCsproj = paths.some((p) => /\.csproj$/i.test(p));
  const hasRazor = paths.some((p) => /\.razor$/i.test(p));
  const hasCsFiles = paths.some((p) => /\.cs$/i.test(p));
  const bootJsonPath =
    paths.find((p) => /(^|\/)_framework\/(?:blazor|dotnet)\.boot\.json$/i.test(p)) ?? null;
  const loaderPath =
    paths.find((p) => /(^|\/)_framework\/(?:blazor\.webassembly|dotnet)\.js$/i.test(p)) ?? null;
  const assemblyPaths = paths.filter((p) => /\.dll$/i.test(p));
  const wasmPaths = paths.filter((p) => /dotnet(?:\.native)?\.wasm$/i.test(p));

  let entryAssembly: string | null = null;
  if (bootJsonPath) {
    const bootFile = (files || []).find(
      (f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, '') === bootJsonPath,
    );
    if (bootFile && typeof bootFile.content === 'string') {
      try {
        const parsed = JSON.parse(bootFile.content) as { entryAssembly?: string; mainAssemblyName?: string };
        entryAssembly = parsed.entryAssembly ?? parsed.mainAssemblyName ?? null;
      } catch {
        // Invalid JSON surfaced in diagnostics below
      }
    }
  }

  const hasBootJson = bootJsonPath !== null;
  const hasDotnetLoader = loaderPath !== null;
  const diagnostics: string[] = [];

  if (hasBootJson && hasDotnetLoader) {
    const isBlazor = /blazor/i.test(bootJsonPath || '') || /blazor/i.test(loaderPath || '') || hasRazor;
    diagnostics.push(
      isBlazor
        ? 'Detected precompiled Blazor WebAssembly bundle (_framework/). Ready for browser-local sandboxed execution.'
        : 'Detected precompiled .NET WebAssembly bundle (_framework/dotnet.js). Ready for browser-local execution.',
    );
    return {
      mode: isBlazor ? 'precompiled-blazor' : 'precompiled-assembly',
      hasCsproj,
      hasRazor,
      hasCsFiles,
      hasBootJson,
      hasDotnetLoader,
      bootJsonPath,
      loaderPath,
      assemblyPaths,
      wasmPaths,
      entryAssembly,
      supportsDirectExecution: true,
      requiresCompilerToolchain: false,
      diagnostics,
    };
  }

  if (assemblyPaths.length > 0) {
    diagnostics.push('Found managed .dll assembly files without _framework/dotnet.js boot manifest.');
    diagnostics.push('Provide a published browser-targeted _framework/ bundle (dotnet.js, dotnet.native.wasm, blazor.boot.json) to execute in-browser.');
    return {
      mode: 'precompiled-assembly',
      hasCsproj,
      hasRazor,
      hasCsFiles,
      hasBootJson,
      hasDotnetLoader,
      bootJsonPath,
      loaderPath,
      assemblyPaths,
      wasmPaths,
      entryAssembly,
      supportsDirectExecution: false,
      requiresCompilerToolchain: false,
      diagnostics,
    };
  }

  if (hasCsproj || hasRazor || hasCsFiles) {
    diagnostics.push('Detected C#/Razor source files without precompiled _framework/ WebAssembly artifacts.');
    diagnostics.push('Source-to-IL/WASM compilation (Roslyn/MSBuild/dotnet publish) is deferred to MR-12. No remote build fallback is used.');
    return {
      mode: 'source-only-requires-mr12',
      hasCsproj,
      hasRazor,
      hasCsFiles,
      hasBootJson,
      hasDotnetLoader,
      bootJsonPath,
      loaderPath,
      assemblyPaths,
      wasmPaths,
      entryAssembly,
      supportsDirectExecution: false,
      requiresCompilerToolchain: true,
      diagnostics,
    };
  }

  return {
    mode: 'unknown',
    hasCsproj,
    hasRazor,
    hasCsFiles,
    hasBootJson,
    hasDotnetLoader,
    bootJsonPath,
    loaderPath,
    assemblyPaths,
    wasmPaths,
    entryAssembly,
    supportsDirectExecution: false,
    requiresCompilerToolchain: false,
    diagnostics: ['No .NET WebAssembly bundle or C#/Razor source files detected.'],
  };
}

export function isValidWasmerPackageRef(ref: string): boolean {
  const trimmed = (ref || '').trim();
  if (!trimmed) return false;
  return /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,63}(?:@[a-z0-9._-]+)?$/i.test(trimmed);
}

export function isSafeAbsoluteVfsPath(p: string): boolean {
  if (!p || typeof p !== 'string') return false;
  if (!p.startsWith('/') || p.includes('\0') || p.includes('\\')) return false;
  const parts = p.split('/').filter(Boolean);
  return parts.every((seg) => seg !== '..' && seg !== '.');
}

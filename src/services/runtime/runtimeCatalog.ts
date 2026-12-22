import { EXECUTION_MODE } from './executionPolicy';
import type { RuntimeCapabilities, RuntimeDescriptor } from './contracts';
import { UniversalRuntimeRegistry } from './runtimeRegistry';

const REVIEW_DATE = '2026-12-19';

function emptyCapabilities(overrides?: {
  engine?: Partial<RuntimeCapabilities['engine']>;
  language?: Partial<RuntimeCapabilities['language']>;
  framework?: Partial<RuntimeCapabilities['framework']>;
  compiler?: Partial<RuntimeCapabilities['compiler']>;
  database?: Partial<RuntimeCapabilities['database']>;
  tooling?: Partial<RuntimeCapabilities['tooling']>;
}): RuntimeCapabilities {
  return {
    engine: {
      execution: false,
      persistentSession: false,
      multiFile: false,
      cancellation: false,
      snapshotState: false,
      stdin: false,
      ...overrides?.engine,
    },
    language: {
      languages: [],
      repl: false,
      scripting: false,
      dynamicImport: false,
      ...overrides?.language,
    },
    framework: {
      frameworks: [],
      devServer: false,
      htmlPreview: false,
      interactiveForms: false,
      hmr: false,
      ...overrides?.framework,
    },
    compiler: {
      compilation: false,
      buildPipeline: false,
      wasmTarget: false,
      sourceMaps: false,
      ...overrides?.compiler,
    },
    database: {
      sql: false,
      transactions: false,
      persistentStorage: false,
      schemaInspection: false,
      embeddedEngine: false,
      ...overrides?.database,
    },
    tooling: {
      packages: false,
      packageManagers: [],
      terminal: false,
      filesystem: false,
      networking: 'none',
      debugging: false,
      testing: false,
      ...overrides?.tooling,
    },
  };
}

/**
 * Pure metadata catalog for all current and planned browser runtimes.
 * Zero heavy imports: inspecting descriptors never downloads, imports, or boots engines.
 */
export const RUNTIME_DESCRIPTORS: readonly RuntimeDescriptor[] = [
  {
    id: 'webcontainer',
    name: 'WebContainer',
    category: 'container',
    version: '1.6.4',
    abi: 'webcontainer',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: {
        execution: true,
        persistentSession: true,
        multiFile: true,
        cancellation: true,
        snapshotState: false,
        stdin: true,
      },
      language: {
        languages: ['javascript', 'typescript', 'node', 'shell'],
        repl: true,
        scripting: true,
        dynamicImport: true,
      },
      framework: {
        frameworks: [
          'react',
          'react-vite',
          'vue',
          'vue-vite',
          'angular',
          'svelte',
          'solid',
          'preact',
          'nextjs',
          'nuxt',
          'sveltekit',
          'remix',
          'astro',
          'gatsby',
          'vite',
          'express',
          'fastify',
          'nestjs',
          'hono',
          'koa',
          'node-cli',
          'typescript',
        ],
        devServer: true,
        htmlPreview: true,
        interactiveForms: true,
        hmr: true,
      },
      compiler: {
        compilation: true,
        buildPipeline: true,
        wasmTarget: false,
        sourceMaps: true,
      },
      tooling: {
        packages: true,
        packageManagers: ['npm', 'pnpm', 'yarn'],
        terminal: true,
        filesystem: true,
        networking: 'loopback-virtual',
        debugging: false,
        testing: true,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: true,
      sharedArrayBuffer: true,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium (COOP/COEP)', 'Firefox (COOP/COEP)', 'Safari (COOP/COEP)'],
    },
    resourceCost: {
      initialDownloadTier: 'large',
      memoryTier: 'high',
      coldStartTier: 'moderate',
    },
    isolation: 'cross-origin-isolated-worker',
    assetIntegrity: {
      pinningStrategy: 'npm-lockfile',
      hashesVerified: false,
      pinnedAssets: ['@webcontainer/api@^1.6.4'],
    },
    license: {
      spdx: 'Proprietary / StackBlitz Terms',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://webcontainers.io/guides/commercial-usage',
      reviewDate: REVIEW_DATE,
      notes: 'Official StackBlitz terms (verified 2026-12-19): @webcontainer/api wrapper is MIT, free for OSS/prototypes/POCs; commercial production SaaS distribution requires a paid StackBlitz Enterprise/Commercial WebContainer API license. Blocked when requireApprovedLicense=true.',
    },
    evidence: {
      testedVersions: ['1.6.4'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: [
        'package.json',
        'src/services/webcontainer/webcontainerService.ts',
        'src/services/webcontainer/webcontainerSupport.ts',
        'src/services/webcontainer/projectCommandDetection.ts',
      ],
      historicalEvidence: [
        {
          ref: 'scripts/e2e-final-runtime-proof.mjs',
          kind: 'browser-e2e',
          note: 'Historical WebContainer runtime proof script; not re-executed in MR-00/MR-01/MR-02.',
        },
        {
          ref: 'scripts/e2e-nextjs-real-runtime.mjs',
          kind: 'browser-e2e',
          note: 'Historical Next.js WebContainer browser verification script; not re-executed in MR-00/MR-01/MR-02.',
        },
        {
          ref: 'scripts/e2e-astro-angular-runtime.mjs',
          kind: 'browser-e2e',
          note: 'Historical Astro/Angular WebContainer browser verification script; not re-executed in MR-00/MR-01/MR-02.',
        },
      ],
    },
    constraints: [
      {
        code: 'COOP_COEP_REQUIRED',
        severity: 'blocker',
        description: 'Requires HTTPS secure context, COOP: same-origin, COEP: require-corp, and SharedArrayBuffer.',
      },
      {
        code: 'NO_NATIVE_RUST_TURBOPACK',
        severity: 'warning',
        description: 'Native Rust bindings (such as Next.js Turbopack) cannot execute inside WebContainer.',
      },
    ],
    limitations: [
      'Requires cross-origin isolation (COOP/COEP) and SharedArrayBuffer.',
      'Native OS binaries and native Rust bindings (e.g. Turbopack) are unsupported.',
      'Commercial-use licensing requires review against current StackBlitz terms.',
    ],
    adapterKey: 'webcontainer',
  },
  {
    id: 'pyodide',
    name: 'Pyodide',
    category: 'language-runtime',
    version: '0.27.8',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: {
        execution: true,
        persistentSession: true,
        multiFile: true,
        cancellation: true,
        snapshotState: false,
        stdin: false,
      },
      language: {
        languages: ['python'],
        repl: true,
        scripting: true,
        dynamicImport: true,
      },
      framework: {
        frameworks: ['wsgi-stdlib', 'asgi-stdlib', 'pytest', 'numpy', 'pandas', 'scipy', 'matplotlib', 'scikit-learn', 'sympy', 'networkx'],
        devServer: false,
        htmlPreview: true,
        interactiveForms: false,
        hmr: false,
      },
      tooling: {
        packages: true,
        packageManagers: ['micropip'],
        terminal: false,
        filesystem: true,
        networking: 'none',
        debugging: false,
        testing: true,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'large',
      memoryTier: 'high',
      coldStartTier: 'moderate',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'immutable-version-url',
      hashesVerified: false,
      pinnedAssets: ['https://cdn.jsdelivr.net/pyodide/v0.27.8/full/'],
    },
    license: {
      spdx: 'MPL-2.0 AND PSF-2.0',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/pyodide/pyodide',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['0.27.8'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: [
        'src/services/nativeRuntime/adapters/pyodideWorkerAdapter.ts',
        'src/services/nativeRuntime/workerClient.ts',
        'src/services/nativeRuntime/security.ts',
      ],
      historicalEvidence: [
        {
          ref: 'scripts/e2e-phase19-native-runtimes-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime browser smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
        {
          ref: 'scripts/e2e-phase20-isolation-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime isolation smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
      ],
    },
    constraints: [
      {
        code: 'NO_RAW_SOCKETS',
        severity: 'warning',
        description: 'No raw TCP/UDP sockets, subprocesses, multiprocessing, or arbitrary outbound network access.',
      },
    ],
    limitations: [
      'Unsupported: native C extensions not compiled for Pyodide (e.g. torch, tensorflow, psycopg2, mysqlclient, opencv-python, playwright, grpcio, uvloop).',
      'External PyPI downloads are blocked by opaque-origin sandbox CSP; only pinned Pyodide 0.27.8 lockfile packages load automatically.',
      'Flask, FastAPI, and Django are not in the Pyodide 0.27.8 lockfile; raw TCP/UDP server sockets (uvicorn, gunicorn, app.run, runserver) are unsupported.',
      'Pure-Python WSGI/ASGI request-handler dispatch runs locally without sockets.',
    ],
    adapterKey: 'pyodide',
  },
  {
    id: 'php-wasm',
    name: 'PHP-WASM',
    category: 'language-runtime',
    version: '3.1.68',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: {
        execution: true,
        persistentSession: true,
        multiFile: true,
        cancellation: true,
        snapshotState: false,
        stdin: false,
      },
      language: {
        languages: ['php'],
        repl: false,
        scripting: true,
        dynamicImport: false,
      },
      framework: {
        frameworks: ['php'],
        devServer: false,
        htmlPreview: true,
        interactiveForms: true,
        hmr: false,
      },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: false,
        schemaInspection: true,
        embeddedEngine: true,
      },
      tooling: {
        packages: false,
        packageManagers: [],
        terminal: false,
        filesystem: true,
        networking: 'none',
        debugging: false,
        testing: false,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'medium',
      memoryTier: 'medium',
      coldStartTier: 'moderate',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'immutable-version-url',
      hashesVerified: false,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@php-wasm/universal@3.1.68/+esm',
        'https://cdn.jsdelivr.net/npm/@php-wasm/web-8-3@3.1.68/',
      ],
    },
    license: {
      spdx: 'GPL-2.0-or-later AND PHP-3.01',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/WordPress/wordpress-playground',
      reviewDate: REVIEW_DATE,
      notes: 'Confirm GPL-2.0-or-later compliance before bundling or commercial redistribution.',
    },
    evidence: {
      testedVersions: ['3.1.68 (PHP 8.3.37)'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/phpWorkerAdapter.ts'],
      historicalEvidence: [
        {
          ref: 'scripts/e2e-phase19-native-runtimes-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime browser smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
        {
          ref: 'scripts/e2e-phase20-isolation-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime isolation smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
      ],
    },
    constraints: [],
    limitations: [
      'No Composer network installs, MySQL/PostgreSQL TCP sockets, cURL outbound internet requests, or proc_open.',
      'In-memory /www filesystem with PDO SQLite only; no persistent server daemon.',
    ],
    adapterKey: 'php-wasm',
  },
  {
    id: 'wordpress-playground',
    name: 'WordPress Playground',
    category: 'language-runtime',
    version: '3.1.68',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: {
        execution: true,
        persistentSession: true,
        multiFile: true,
        cancellation: true,
        snapshotState: false,
        stdin: false,
      },
      language: {
        languages: ['php'],
        repl: false,
        scripting: true,
        dynamicImport: false,
      },
      framework: {
        frameworks: ['wordpress', 'php'],
        devServer: false,
        htmlPreview: true,
        interactiveForms: true,
        hmr: false,
      },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: false,
        schemaInspection: false,
        embeddedEngine: true,
      },
      tooling: {
        packages: false,
        packageManagers: [],
        terminal: false,
        filesystem: true,
        networking: 'none',
        debugging: false,
        testing: false,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'large',
      memoryTier: 'high',
      coldStartTier: 'slow',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@wp-playground/wordpress@3.1.68/+esm',
        'wp-6.7.tar.zst (sha256: eee1e6b00b3886a6b387229323ee311960ff61502aebdb3ef03e06eb78b4fc87)',
        'sqlite-database-integration-trunk.zip (sha256: 746ab8f34c88354cf3d41f30b81d88c5df16560f6831ed3f357e86f665d84605)',
      ],
    },
    license: {
      spdx: 'GPL-2.0-or-later',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/WordPress/wordpress-playground',
      reviewDate: REVIEW_DATE,
      notes: 'Verify GPL-2.0-or-later obligations prior to bundling WordPress core assets.',
    },
    evidence: {
      testedVersions: ['3.1.68 (WP 6.7 + PHP 8.3.37)'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/phpWorkerAdapter.ts'],
      historicalEvidence: [
        {
          ref: 'scripts/e2e-phase19-native-runtimes-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime browser smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
        {
          ref: 'scripts/e2e-phase20-isolation-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime isolation smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
      ],
    },
    constraints: [
      {
        code: 'EPHEMERAL_WP_CREDENTIALS',
        severity: 'info',
        description: 'Uses isolated ephemeral sandbox credentials (admin / password) with SQLite drop-in.',
      },
    ],
    limitations: [
      'No remote plugin/theme downloads from wordpress.org inside PHP.',
      'No external SMTP email, persistent cloud disk state across resets, or real cron daemons.',
    ],
    adapterKey: 'wordpress-playground',
  },
  {
    id: 'jq-wasm',
    name: 'jq WASM',
    category: 'data-tool',
    version: '3.0.0-jq-1.8.2',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: {
        execution: true,
        persistentSession: false,
        multiFile: false,
        cancellation: true,
        snapshotState: false,
        stdin: false,
      },
      language: {
        languages: ['jq', 'json'],
        repl: false,
        scripting: true,
        dynamicImport: false,
      },
      tooling: {
        packages: false,
        packageManagers: [],
        terminal: false,
        filesystem: false,
        networking: 'none',
        debugging: false,
        testing: false,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'tiny',
      memoryTier: 'low',
      coldStartTier: 'fast',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'immutable-version-url',
      hashesVerified: false,
      pinnedAssets: ['https://cdn.jsdelivr.net/npm/jq-wasm@3.0.0-jq-1.8.2/'],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/owenthereal/jq-wasm',
      reviewDate: REVIEW_DATE,
      notes: 'npm package jq-wasm@3.0.0-jq-1.8.2 (MIT, Copyright (c) 2024 Owen Ou) bundling upstream jq 1.8.2 (https://github.com/jqlang/jq, MIT).',
    },
    evidence: {
      testedVersions: ['3.0.0-jq-1.8.2'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/jqWorkerAdapter.ts'],
      historicalEvidence: [
        {
          ref: 'scripts/e2e-phase19-native-runtimes-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime browser smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
        {
          ref: 'scripts/e2e-phase20-isolation-smoke.mjs',
          kind: 'smoke-test',
          note: 'Historical native runtime isolation smoke test; not re-executed in MR-00/MR-01/MR-02.',
        },
      ],
    },
    constraints: [],
    limitations: [
      'Single-document JSON input processing only.',
      'No shell piping, external file imports outside workspace JSON, or outbound network access.',
    ],
    adapterKey: 'jq-wasm',
  },
  // Planned engines (metadata only; no SDK installed, no fake adapter).
  {
    id: 'wasmer-js',
    name: 'Wasmer JS SDK',
    category: 'wasm-vm',
    version: '0.8.0',
    abi: 'wasi-preview1',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, multiFile: true, cancellation: true, stdin: true },
      language: { languages: ['wasm', 'wasi', 'wasix'], scripting: false },
      tooling: { packages: false, packageManagers: [], terminal: true, filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: true,
      sharedArrayBuffer: true,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium (COOP/COEP)', 'Firefox (COOP/COEP)'],
    },
    resourceCost: {
      initialDownloadTier: 'medium',
      memoryTier: 'high',
      coldStartTier: 'moderate',
      estimatedDownloadMb: 6,
    },
    isolation: 'cross-origin-isolated-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@wasmer/sdk@0.8.0/dist/index.mjs',
        'wasmer_js_bg.wasm (bytes: 5698342, sha256: e6a68badcff806ed82bcd8de033058fda6835583c51a115c2d9213839791d61b)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/wasmerio/wasmer-js',
      licenseUrl: 'https://cdn.jsdelivr.net/npm/@wasmer/sdk@0.8.0/LICENSE',
      reviewDate: REVIEW_DATE,
      notes: 'MIT licensed (unlike @wasmer/sdk@0.19.x Modified MIT). Verified no >1M MAU attribution clause in 0.8.0.',
    },
    evidence: {
      testedVersions: ['0.8.0'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/wasmerWorkerAdapter.ts'],
    },
    constraints: [
      {
        code: 'COOP_COEP_REQUIRED',
        severity: 'warning',
        description: 'Requires SharedArrayBuffer and cross-origin isolation (COOP/COEP).',
      },
    ],
    limitations: [
      'Executes compiled WASI/WASIX .wasm modules only; native OS binaries are unsupported.',
      'External registry package pulls and outbound sockets are blocked by worker sandbox policy.',
    ],
    adapterKey: 'wasmer-js',
  },
  {
    id: 'micropython-wasm',
    name: 'MicroPython WASM',
    category: 'language-runtime',
    version: '1.29.0-6',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, multiFile: true, cancellation: true },
      language: { languages: ['python', 'micropython'], repl: true, scripting: true },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'small',
      memoryTier: 'low',
      coldStartTier: 'fast',
      estimatedDownloadMb: 1,
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@micropython/micropython-webassembly-pyscript@1.29.0-6/micropython.mjs (sha256: 26cc7a99064a16518ab9a695e848efb248bfce504aee56ae73b2af35f3dcbf8b)',
        'micropython.wasm (bytes: 449553, sha256: d5913c9327072e71d3e7a2e9384ea326f7d784bcc2f50a01b602c52bd2bdcafd)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/micropython/micropython',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['1.29.0-6 (MicroPython 1.29.0)'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/micropythonWorkerAdapter.ts'],
    },
    constraints: [
      {
        code: 'MICROPYTHON_SUBSET_ONLY',
        severity: 'warning',
        description: 'Subset of CPython stdlib only; scientific packages (numpy/pandas/scipy/matplotlib) require Pyodide.',
      },
    ],
    limitations: [
      'Lightweight MicroPython stdlib subset; not CPython-compatible.',
      'No pip/micropip installs, native C extensions, or outbound network access.',
    ],
    adapterKey: 'micropython-wasm',
  },
  {
    id: 'ruby-wasm',
    name: 'Ruby.wasm',
    category: 'language-runtime',
    version: '2.10.1',
    abi: 'wasi-preview1',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, cancellation: true, multiFile: true, stdin: true },
      language: { languages: ['ruby'], repl: true, scripting: true, dynamicImport: false },
      framework: { frameworks: ['rack-stdlib', 'ruby'], devServer: false, htmlPreview: true, interactiveForms: false, hmr: false },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'large',
      memoryTier: 'medium',
      coldStartTier: 'moderate',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@ruby/wasm-wasi@2.10.1/+esm',
        'https://cdn.jsdelivr.net/npm/@bjorn3/browser_wasi_shim@0.4.2/+esm',
        'ruby+stdlib.wasm@2.10.1 (bytes: 30635497, sha256: 4b814fc9d13505ea5b4c1f3bd3a7cc7ccca137f551196b9b21f0a7caf9cc5878)',
      ],
    },
    license: {
      spdx: 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/ruby/ruby.wasm',
      reviewDate: REVIEW_DATE,
      notes: '@ruby/wasm-wasi@2.10.1 and @ruby/3.4-wasm-wasi@2.10.1 are MIT; bundled CRuby 3.4 is BSD-2-Clause OR Ruby; @bjorn3/browser_wasi_shim@0.4.2 is MIT OR Apache-2.0.',
    },
    evidence: {
      testedVersions: ['2.10.1 (Ruby 3.4 + stdlib)'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/rubyWorkerAdapter.ts'],
    },
    constraints: [
      {
        code: 'NO_RAW_SOCKETS',
        severity: 'warning',
        description: 'No native C-extension gems, Bundler network installs, Process.fork, or raw TCP/UDP sockets.',
      },
    ],
    limitations: [
      'Unsupported: native C gems (nokogiri, pg, mysql2, sqlite3, bcrypt, ffi, puma, bootsnap), Bundler network installs (CSP-blocked), POSIX forks, and full Rails/Hanami servers.',
      'Pure-Ruby Rack call(env) handler dispatch runs locally without sockets.',
    ],
    adapterKey: 'ruby-wasm',
  },
  {
    id: 'dotnet-wasm',
    name: '.NET WASM',
    category: 'language-runtime',
    version: '8.0-10.0-host-bundle',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true, multiFile: true },
      language: { languages: ['csharp', 'dotnet'], scripting: false },
      framework: { frameworks: ['blazor-wasm', 'razor-components'], htmlPreview: true, interactiveForms: true },
      compiler: { compilation: false, wasmTarget: true },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'very-large',
      memoryTier: 'very-high',
      coldStartTier: 'slow',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'immutable-version-url',
      hashAlgorithm: 'sri',
      hashesVerified: false,
      pinnedAssets: [
        'Microsoft.NETCore.App.Runtime.Mono.browser-wasm@8.0.34 (reference host target)',
        'User-supplied _framework/blazor.boot.json or dotnet.boot.json + dotnet.js + dotnet.native.wasm (SHA-256/384/512 byte-verified at load time)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/dotnet/runtime',
      reviewDate: REVIEW_DATE,
      notes: 'MIT-licensed .NET runtime; precompiled browser-targeted bundles execute user-supplied _framework/ artifacts verified via SHA-256/384/512 before boot.',
    },
    evidence: {
      testedVersions: ['8.0.34 (Mono browser-wasm)', '8.0-10.0-host-bundle'],
      testedBrowsers: ['Chromium'],
      verificationMethod: 'browser-e2e',
      lastVerifiedDate: '2026-12-22',
      evidenceRefs: [
        'src/services/nativeRuntime/adapters/dotnetWorkerAdapter.ts',
        'src/services/nativeRuntime/dotnetBundle.ts',
        'scripts/fx02-dotnet-wasm-tests.mjs',
        'scripts/fx02-dotnet-browser-smoke.mjs',
      ],
    },
    constraints: [
      {
        code: 'NO_SOURCE_COMPILER',
        severity: 'warning',
        description: 'Roslyn/MSBuild/dotnet publish source compilation is deferred to MR-12. Only precompiled _framework/ bundles execute directly.',
      },
    ],
    limitations: [
      'Separates editor support, precompiled execution, and source compilation (C#/Razor compiler toolchains deferred to MR-12).',
      'Requires published _framework/blazor.boot.json (or dotnet.boot.json) + dotnet.js + managed .wasm/.dll assemblies; all declared SRI hashes are byte-verified prior to boot.',
      'Browser-verified in Chromium with .NET 8.0.34 (headless worker console + interactive Blazor WASM iframe). Firefox/Safari and .NET 9/10 remain unverified.',
    ],
    adapterKey: 'dotnet-wasm',
  },
  {
    id: 'webr',
    name: 'webR',
    category: 'language-runtime',
    version: '0.6.1',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, cancellation: true, multiFile: true },
      language: { languages: ['r'], repl: true, scripting: true },
      framework: { frameworks: ['ggplot2', 'dplyr', 'tidyr', 'readr'], htmlPreview: true },
      tooling: { packages: true, packageManagers: ['webr-repo'], filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'very-large',
      memoryTier: 'high',
      coldStartTier: 'slow',
      estimatedDownloadMb: 19,
    },
    isolation: 'dedicated-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://webr.r-wasm.org/v0.6.1/webr.mjs (bytes: 66782, sha256: c8b84e8afab7598311f020019b4073e282d95f3f832ef0df38b5605b2d9bf4b7)',
        'https://webr.r-wasm.org/v0.6.1/R.wasm (bytes: 18653928, sha256: 8111f2043558ffccd1f5230786c34405b000936e02da4847373d15229449fdb6)',
      ],
    },
    license: {
      spdx: 'GPL-2.0-or-later AND GPL-3.0-or-later AND MIT',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/r-wasm/webr',
      licenseUrl: 'https://github.com/r-wasm/webr/blob/main/LICENSE.md',
      reviewDate: REVIEW_DATE,
      notes: 'R core is GPL-2/GPL-3; webR JS wrapper includes MIT/BSD components. Review GPL obligations before bundling.',
    },
    evidence: {
      testedVersions: ['0.6.1'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/webrWorkerAdapter.ts'],
    },
    constraints: [
      {
        code: 'NO_SHINY_SERVER',
        severity: 'warning',
        description: 'Shiny servers (httpuv WebSocket / Shinylive Service Worker proxy) are unsupported in isolated worker mode.',
      },
    ],
    limitations: [
      'GPL review required for R core distribution.',
      'Shiny browser-local interactive servers require a same-origin Service Worker bridge and are unsupported in MR-10.',
      'Curated packages allowlist: ggplot2, dplyr, tidyr, readr via repo.r-wasm.org.',
    ],
    adapterKey: 'webr',
  },
  {
    id: 'wasmoon',
    name: 'Wasmoon',
    category: 'language-runtime',
    version: '1.16.0',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, multiFile: true, cancellation: true },
      language: { languages: ['lua', 'lua-5.4'], repl: true, scripting: true },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'tiny',
      memoryTier: 'low',
      coldStartTier: 'fast',
      estimatedDownloadMb: 1,
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/wasmoon@1.16.0/+esm',
        'glue.wasm (bytes: 271581, sha256: 95f3f19ddb740125883bc41d5ec670cd0828e7b58c8bdad385323cbff497b55c)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/ceifa/wasmoon',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['1.16.0 (Lua 5.4)'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/wasmoonWorkerAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Lua 5.4 WASM VM only; native C Lua modules and LÖVE/Love2D (love.js/SDL2/LuaJIT) are unsupported.',
    ],
    adapterKey: 'wasmoon',
  },
  {
    id: 'fengari',
    name: 'Fengari',
    category: 'language-runtime',
    version: '0.1.4',
    abi: 'js-interpreter',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, multiFile: true, cancellation: true },
      language: { languages: ['lua', 'lua-5.3'], repl: true, scripting: true },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: false,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'tiny',
      memoryTier: 'low',
      coldStartTier: 'instant',
      estimatedDownloadMb: 1,
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/fengari-web@0.1.4/dist/fengari-web.js (bytes: 219632, sha256: fbea0ee4b2e38840f96b03eb7ee162ae391127df26fccd000a2b8756535c8186)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/fengari-lua/fengari-web',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['0.1.4 (Lua 5.3)'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/fengariWorkerAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Pure JS Lua 5.3 VM without native C modules or Lua 5.4 syntax.',
      'LÖVE/Love2D (love.js/SDL2/LuaJIT) is unsupported.',
    ],
    adapterKey: 'fengari',
  },
  {
    id: 'quickjs-wasm',
    name: 'QuickJS WASM',
    category: 'language-runtime',
    version: '0.32.0',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, multiFile: true, cancellation: true },
      language: { languages: ['javascript'], repl: true, scripting: true, dynamicImport: true },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'small',
      memoryTier: 'low',
      coldStartTier: 'fast',
      estimatedDownloadMb: 1,
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/quickjs-emscripten-core@0.32.0/+esm',
        'emscripten-module.wasm (bytes: 503134, sha256: 105c3bed22d457e43e3d1c3c1c6959fda62a8fe06f0fc8a985303c3a2be72232)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/justjake/quickjs-emscripten',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['0.32.0'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/quickjsWorkerAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Isolated ES2023 VM with explicit memory/stack/interrupt limits.',
      'No unrestricted host DOM, fetch, WebSocket, or Node.js standard library access.',
    ],
    adapterKey: 'quickjs-wasm',
  },
  {
    id: 'swi-prolog-wasm',
    name: 'SWI-Prolog WASM',
    category: 'language-runtime',
    version: '8.3.1',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, multiFile: true, cancellation: true },
      language: { languages: ['prolog'], repl: true, scripting: true },
      tooling: { filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'medium',
      memoryTier: 'medium',
      coldStartTier: 'moderate',
      estimatedDownloadMb: 4,
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/swipl-wasm@8.3.1/dist/swipl/swipl-web.js',
        'swipl-web.wasm (bytes: 2404377, sha256: ee1d7df2569f194d0655705d06907f1067260c4115fd3ea7b9f3a0ae57a7e5f3)',
        'swipl-web.data (bytes: 1658458, sha256: 90d41c055fed87ae1c6542c8b3863abd8cee8b1e5fc9740013f0dfec6036cb03)',
      ],
    },
    license: {
      spdx: 'BSD-2-Clause',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/SWI-Prolog/npm-swipl-wasm',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['8.3.1'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/nativeRuntime/adapters/swiPrologWorkerAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Local Pengines-compatible JSON request envelope only; remote Pengines servers are unsupported.',
    ],
    adapterKey: 'swi-prolog-wasm',
  },
  {
    id: 'sqlite-wasm',
    name: 'SQLite WASM',
    category: 'database',
    version: '3.55.0-build1',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, cancellation: true, snapshotState: true },
      language: { languages: ['sql', 'sqlite'], repl: true, scripting: true },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: true,
        schemaInspection: true,
        embeddedEngine: true,
      },
      tooling: { terminal: true, filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      opfsOptional: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'small',
      memoryTier: 'low',
      coldStartTier: 'fast',
      estimatedDownloadMb: 1,
    },
    isolation: 'dedicated-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@3.55.0-build1/dist/index.mjs',
        'sqlite3.wasm (bytes: 909466, sha256: 179b9ead9276152427a51ff88a9e670fb35a13ff432713f9fdf0a4788ecdb3b5)',
      ],
    },
    license: {
      spdx: 'Apache-2.0 AND Blessing',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://sqlite.org/wasm/',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['3.55.0-build1'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/database/adapters/sqliteAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Client-side embedded SQLite database; no TCP server or native loadable C extensions.',
      'Project-scoped IndexedDB binary persistence; falls back to volatile memory if IndexedDB is unavailable.',
    ],
    adapterKey: 'sqlite-wasm',
  },
  {
    id: 'pglite',
    name: 'PGlite',
    category: 'database',
    version: '0.6.3',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, cancellation: true, snapshotState: true },
      language: { languages: ['sql', 'postgresql'], repl: true, scripting: true },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: true,
        schemaInspection: true,
        embeddedEngine: true,
      },
      tooling: { terminal: true, filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      opfsOptional: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'medium',
      memoryTier: 'medium',
      coldStartTier: 'moderate',
      estimatedDownloadMb: 16,
    },
    isolation: 'dedicated-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@electric-sql/pglite@0.6.3/dist/index.js',
        'pglite.wasm (bytes: 9465583, sha256: 7bff1593788f8125cd9d1aeaef1ec7fd6f078f1f3949966d13023b900f7663e0)',
        'pglite.data (bytes: 6298042, sha256: 5585c97caed99887444d9910803384acc6a9a966d49302b61a56e6e7ed0c13bd)',
      ],
    },
    license: {
      spdx: 'Apache-2.0 AND PostgreSQL',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/electric-sql/pglite',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['0.6.3'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/database/adapters/pgliteAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Single-connection browser-local PostgreSQL WASM; no TCP port 5432 or native server daemon.',
      'Project-scoped IdbFs persistence; falls back to volatile MemoryFS when IndexedDB is unavailable.',
    ],
    adapterKey: 'pglite',
  },
  {
    id: 'duckdb-wasm',
    name: 'DuckDB-WASM',
    category: 'database',
    version: '1.32.0',
    abi: 'emscripten',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, cancellation: true, snapshotState: true },
      language: { languages: ['sql', 'duckdb'], repl: true, scripting: true },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: true,
        schemaInspection: true,
        embeddedEngine: true,
      },
      tooling: { terminal: true, filesystem: true, networking: 'none' },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      minBrowsers: ['Chromium', 'Firefox', 'Safari'],
    },
    resourceCost: {
      initialDownloadTier: 'very-large',
      memoryTier: 'high',
      coldStartTier: 'moderate',
      estimatedDownloadMb: 35,
    },
    isolation: 'dedicated-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.32.0/+esm',
        'duckdb-eh.wasm (bytes: 34242586, sha256: 4c221bfa59c11f24dbd750e70c90b9252eca6eec5633936e6a2ec766e55fd879)',
        'duckdb-browser-eh.worker.js (bytes: 772759, sha256: f8ab72b6b90b3ad83077d47426d4a99d5d9a4c7e07cba1a2be37d655adc7c1ab)',
      ],
    },
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/duckdb/duckdb-wasm',
      reviewDate: REVIEW_DATE,
    },
    evidence: {
      testedVersions: ['1.32.0'],
      testedBrowsers: [],
      verificationMethod: 'source-inspection',
      evidenceRefs: ['src/services/database/adapters/duckdbAdapter.ts'],
    },
    constraints: [],
    limitations: [
      'Analytical in-memory DuckDB-WASM (~34 MB) with IndexedDB SQL table snapshots.',
      'Unrestricted remote HTTP/S3 Parquet fetching is blocked by policy; register local files explicitly.',
    ],
    adapterKey: 'duckdb-wasm',
  },
];

/**
 * Builds the default pre-populated registry with lazy adapter factories
 * strictly for already-integrated browser runtimes.
 */
export function createDefaultRuntimeRegistry(): UniversalRuntimeRegistry {
  const registry = new UniversalRuntimeRegistry();
  for (const descriptor of RUNTIME_DESCRIPTORS) {
    switch (descriptor.adapterKey) {
      case 'webcontainer':
        registry.register(descriptor, async () => {
          const { createWebContainerBridgeAdapter } = await import('./adapters/existingAdapters');
          return createWebContainerBridgeAdapter(descriptor);
        });
        break;
      case 'pyodide':
        registry.register(descriptor, async () => {
          const { loadPyodideBridge } = await import('./adapters/existingAdapters');
          return loadPyodideBridge(descriptor);
        });
        break;
      case 'php-wasm':
        registry.register(descriptor, async () => {
          const { loadPhpBridge } = await import('./adapters/existingAdapters');
          return loadPhpBridge(descriptor);
        });
        break;
      case 'wordpress-playground':
        registry.register(descriptor, async () => {
          const { loadWordPressBridge } = await import('./adapters/existingAdapters');
          return loadWordPressBridge(descriptor);
        });
        break;
      case 'jq-wasm':
        registry.register(descriptor, async () => {
          const { loadJqBridge } = await import('./adapters/existingAdapters');
          return loadJqBridge(descriptor);
        });
        break;
      case 'ruby-wasm':
        registry.register(descriptor, async () => {
          const { loadRubyBridge } = await import('./adapters/existingAdapters');
          return loadRubyBridge(descriptor);
        });
        break;
      case 'wasmer-js':
        registry.register(descriptor, async () => {
          const { loadWasmerBridge } = await import('./adapters/existingAdapters');
          return loadWasmerBridge(descriptor);
        });
        break;
      case 'micropython-wasm':
        registry.register(descriptor, async () => {
          const { loadMicroPythonBridge } = await import('./adapters/existingAdapters');
          return loadMicroPythonBridge(descriptor);
        });
        break;
      case 'quickjs-wasm':
        registry.register(descriptor, async () => {
          const { loadQuickJsBridge } = await import('./adapters/existingAdapters');
          return loadQuickJsBridge(descriptor);
        });
        break;
      case 'wasmoon':
        registry.register(descriptor, async () => {
          const { loadWasmoonBridge } = await import('./adapters/existingAdapters');
          return loadWasmoonBridge(descriptor);
        });
        break;
      case 'fengari':
        registry.register(descriptor, async () => {
          const { loadFengariBridge } = await import('./adapters/existingAdapters');
          return loadFengariBridge(descriptor);
        });
        break;
      case 'webr':
        registry.register(descriptor, async () => {
          const { loadWebRBridge } = await import('./adapters/existingAdapters');
          return loadWebRBridge(descriptor);
        });
        break;
      case 'swi-prolog-wasm':
        registry.register(descriptor, async () => {
          const { loadSwiPrologBridge } = await import('./adapters/existingAdapters');
          return loadSwiPrologBridge(descriptor);
        });
        break;
      case 'dotnet-wasm':
        registry.register(descriptor, async () => {
          const { loadDotNetBridge } = await import('./adapters/existingAdapters');
          return loadDotNetBridge(descriptor);
        });
        break;
      case 'sqlite-wasm':
        registry.register(descriptor, async () => {
          const { loadSqliteBridge } = await import('./adapters/existingAdapters');
          return loadSqliteBridge(descriptor);
        });
        break;
      case 'pglite':
        registry.register(descriptor, async () => {
          const { loadPgliteBridge } = await import('./adapters/existingAdapters');
          return loadPgliteBridge(descriptor);
        });
        break;
      case 'duckdb-wasm':
        registry.register(descriptor, async () => {
          const { loadDuckDbBridge } = await import('./adapters/existingAdapters');
          return loadDuckDbBridge(descriptor);
        });
        break;
      default:
        registry.register(descriptor);
        break;
    }
  }
  return registry;
}

export const defaultRuntimeRegistry = createDefaultRuntimeRegistry();

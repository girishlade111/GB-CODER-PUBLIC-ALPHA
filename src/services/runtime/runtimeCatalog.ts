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
      upstreamSource: 'https://github.com/jqlang/jq',
      reviewDate: REVIEW_DATE,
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
    version: '0.19.1',
    abi: 'wasi-preview1',
    supportLevel: 'experimental',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true, multiFile: true, cancellation: true, stdin: true },
      language: { languages: ['wasm', 'wasi', 'wasix'], scripting: false },
      tooling: { packages: true, packageManagers: ['wasmer'], terminal: true, filesystem: true, networking: 'none' },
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
      estimatedDownloadMb: 5,
    },
    isolation: 'cross-origin-isolated-worker',
    assetIntegrity: {
      pinningStrategy: 'commit-pinned-sha256',
      hashAlgorithm: 'sha256',
      hashesVerified: true,
      pinnedAssets: [
        'https://cdn.jsdelivr.net/npm/@wasmer/sdk@0.19.1/dist/index.js',
        'wasmer_sdk_js_bg.wasm (bytes: 4828234, sha256: 4935fe09e581c3c6d4da4e547125d828ba4bcfb7a9587da1b86f2f9e5ba1a9d4)',
      ],
    },
    license: {
      spdx: 'LicenseRef-Wasmer-Modified-MIT',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/wasmerio/wasmer-sdk',
      licenseUrl: 'https://cdn.jsdelivr.net/npm/@wasmer/sdk@0.19.1/LICENSE',
      reviewDate: REVIEW_DATE,
      notes: 'Modified MIT License: requires prominent "Wasmer" UI attribution for commercial products with >1M MAU or >$1M monthly revenue.',
    },
    evidence: {
      testedVersions: ['0.19.1'],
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
      'Sandbox networking is disabled (no outbound HTTP/TCP/DNS or remote registry fetches inside sandbox).',
      'Commercial products >1M MAU or >$1M monthly revenue must display "Wasmer" attribution.',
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
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://github.com/ruby/ruby.wasm',
      reviewDate: REVIEW_DATE,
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
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true, multiFile: true },
      language: { languages: ['csharp', 'dotnet'] },
      compiler: { compilation: true, wasmTarget: true },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'very-large',
      memoryTier: 'very-high',
      coldStartTier: 'slow',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'MIT (verify runtime components before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/dotnet/runtime',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; large initial runtime download and memory footprint.'],
  },
  {
    id: 'webr',
    name: 'webR',
    category: 'language-runtime',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true, multiFile: true },
      language: { languages: ['r'], repl: true, scripting: true },
      tooling: { packages: true, filesystem: true },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'very-large',
      memoryTier: 'high',
      coldStartTier: 'slow',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'MIT / GPL-2.0-or-later (R core, verify before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/r-wasm/webr',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; GPL review required for R core distribution.'],
  },
  {
    id: 'wasmoon',
    name: 'Wasmoon',
    category: 'language-runtime',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true },
      language: { languages: ['lua'], scripting: true },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'tiny',
      memoryTier: 'low',
      coldStartTier: 'fast',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'MIT (verify before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/ceifa/wasmoon',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01.'],
  },
  {
    id: 'fengari',
    name: 'Fengari',
    category: 'language-runtime',
    version: 'unpinned',
    abi: 'js-interpreter',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true },
      language: { languages: ['lua'], scripting: true },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: false,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'tiny',
      memoryTier: 'low',
      coldStartTier: 'instant',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'MIT (verify before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/fengari-lua/fengari',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; pure JS Lua VM without native C modules.'],
  },
  {
    id: 'quickjs-wasm',
    name: 'QuickJS WASM',
    category: 'language-runtime',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true },
      language: { languages: ['javascript'], scripting: true },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'small',
      memoryTier: 'low',
      coldStartTier: 'fast',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'MIT (verify before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/justjake/quickjs-emscripten',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; no browser DOM or Node.js standard library.'],
  },
  {
    id: 'swi-prolog-wasm',
    name: 'SWI-Prolog WASM',
    category: 'language-runtime',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, cancellation: true },
      language: { languages: ['prolog'], repl: true, scripting: true },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'medium',
      memoryTier: 'medium',
      coldStartTier: 'moderate',
    },
    isolation: 'opaque-iframe-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'BSD-2-Clause (verify bundled libraries before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/SWI-Prolog/swipl-devel',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01.'],
  },
  {
    id: 'sqlite-wasm',
    name: 'SQLite WASM',
    category: 'database',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true },
      language: { languages: ['sql', 'sqlite'] },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: true,
        schemaInspection: true,
        embeddedEngine: true,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      opfsOptional: true,
    },
    resourceCost: {
      initialDownloadTier: 'small',
      memoryTier: 'low',
      coldStartTier: 'fast',
    },
    isolation: 'dedicated-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'blessing (Public Domain equivalent; verify build wrapper)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://sqlite.org/wasm/',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; OPFS persistence requires worker support.'],
  },
  {
    id: 'pglite',
    name: 'PGlite',
    category: 'database',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true },
      language: { languages: ['sql', 'postgresql'] },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: true,
        schemaInspection: true,
        embeddedEngine: true,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
      opfsOptional: true,
    },
    resourceCost: {
      initialDownloadTier: 'medium',
      memoryTier: 'medium',
      coldStartTier: 'moderate',
    },
    isolation: 'dedicated-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'Apache-2.0 / PostgreSQL (verify before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/electric-sql/pglite',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; single-connection embedded PostgreSQL only.'],
  },
  {
    id: 'duckdb-wasm',
    name: 'DuckDB-WASM',
    category: 'database',
    version: 'unpinned',
    abi: 'emscripten',
    supportLevel: 'planned',
    executionMode: EXECUTION_MODE,
    capabilities: emptyCapabilities({
      engine: { execution: true, persistentSession: true },
      language: { languages: ['sql', 'duckdb'] },
      database: {
        sql: true,
        transactions: true,
        persistentStorage: false,
        schemaInspection: true,
        embeddedEngine: true,
      },
    }),
    browserRequirements: {
      secureContext: true,
      crossOriginIsolated: false,
      sharedArrayBuffer: false,
      webAssembly: true,
      webWorkers: true,
    },
    resourceCost: {
      initialDownloadTier: 'large',
      memoryTier: 'high',
      coldStartTier: 'moderate',
    },
    isolation: 'dedicated-worker',
    assetIntegrity: { pinningStrategy: 'not-integrated', hashesVerified: false },
    license: {
      spdx: 'MIT (verify before pinning)',
      commercialUseStatus: 'review-required',
      redistributionStatus: 'review-required',
      upstreamSource: 'https://github.com/duckdb/duckdb-wasm',
      reviewDate: REVIEW_DATE,
    },
    evidence: { testedVersions: [], testedBrowsers: [], verificationMethod: 'none', evidenceRefs: [] },
    constraints: [],
    limitations: ['Not integrated in MR-01; analytical workloads constrained by browser memory.'],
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
      default:
        registry.register(descriptor);
        break;
    }
  }
  return registry;
}

export const defaultRuntimeRegistry = createDefaultRuntimeRegistry();

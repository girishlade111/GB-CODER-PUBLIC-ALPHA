/**
 * MR-01 Targeted Verification Suite — Universal Runtime Registry & Adapter Contracts
 *
 * Usage: node scripts/mr01-runtime-registry-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(process.cwd());
const tempDir = mkdtempSync(join(tmpdir(), 'gbcoder-mr01-'));

const memoryStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memoryStorage.has(k) ? memoryStorage.get(k) : null),
  setItem: (k, v) => memoryStorage.set(k, String(v)),
  removeItem: (k) => memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
};
globalThis.window = {
  localStorage: globalThis.localStorage,
  location: { href: 'https://code.ladestack.in/app/', search: '', origin: 'https://code.ladestack.in' },
  crossOriginIsolated: false,
  isSecureContext: true,
};

const stubWebContainerPlugin = {
  name: 'stub-webcontainer-api',
  setup(build) {
    build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
      path: 'webcontainer-stub',
      namespace: 'stub',
    }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: `
        export class WebContainer {
          static async boot() {
            throw new Error('WebContainer unavailable in Node test environment');
          }
        }
      `,
      loader: 'js',
    }));
  },
};

const outfile = join(tempDir, 'mr01-bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './src/services/runtime/index.ts';
      export {
        createWebContainerBridgeAdapter,
        loadJqBridge,
        loadPyodideBridge,
        loadPhpBridge,
        loadWordPressBridge,
      } from './src/services/runtime/adapters/existingAdapters.ts';
      export { runtimeTrustRegistry } from './src/services/webcontainer/runtimeTrust.ts';
    `,
    resolveDir: ROOT,
    sourcefile: 'mr01-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  plugins: [stubWebContainerPlugin],
  logLevel: 'silent',
});

const {
  REGISTRY_SCHEMA_VERSION,
  RUNTIME_DESCRIPTORS,
  UniversalRuntimeRegistry,
  defaultRuntimeRegistry,
  validateRuntimeDescriptor,
  RuntimeError,
  createWebContainerBridgeAdapter,
  loadJqBridge,
  runtimeTrustRegistry,
} = await import(pathToFileURL(outfile).href);

after(() => {
  runtimeTrustRegistry.clear();
  rmSync(tempDir, { recursive: true, force: true });
});

const EXPECTED_IDS = [
  'webcontainer',
  'wasmer-js',
  'pyodide',
  'micropython-wasm',
  'php-wasm',
  'wordpress-playground',
  'ruby-wasm',
  'dotnet-wasm',
  'webr',
  'wasmoon',
  'fengari',
  'quickjs-wasm',
  'swi-prolog-wasm',
  'sqlite-wasm',
  'pglite',
  'duckdb-wasm',
  'jq-wasm',
];

const ADAPTER_METHODS = [
  'probe',
  'validateEnvironment',
  'installAssets',
  'initialize',
  'mountFiles',
  'execute',
  'streamOutput',
  'syncFiles',
  'interrupt',
  'snapshotState',
  'stop',
  'dispose',
  'getDiagnostics',
];

describe('MR-01 — Universal Runtime Registry & Adapter Contracts', () => {
  test('1. Default registry includes all 17 required engines with valid descriptors and unique IDs', () => {
    assert.equal(defaultRuntimeRegistry.schemaVersion, REGISTRY_SCHEMA_VERSION);
    assert.equal(defaultRuntimeRegistry.size(), EXPECTED_IDS.length);

    for (const id of EXPECTED_IDS) {
      const desc = defaultRuntimeRegistry.get(id);
      assert.ok(desc, `Expected descriptor for ${id}`);
      const check = validateRuntimeDescriptor(desc);
      assert.equal(check.valid, true, `Descriptor ${id} invalid: ${check.errors.join(', ')}`);
      assert.equal(desc.executionMode, 'browser-only');
    }
  });

  test('2. Support levels reflect real evidence; no untested or source-inspected engine is marked verified', () => {
    assert.equal(defaultRuntimeRegistry.getBySupportLevel('verified-full').length, 0);
    assert.equal(defaultRuntimeRegistry.getBySupportLevel('verified-partial').length, 0);

    for (const id of ['webcontainer', 'pyodide', 'php-wasm', 'jq-wasm']) {
      const desc = defaultRuntimeRegistry.get(id);
      assert.equal(desc.supportLevel, 'experimental');
      assert.equal(defaultRuntimeRegistry.hasAdapter(id), true);
      assert.ok(desc.evidence.evidenceRefs.length > 0);
      assert.ok(desc.evidence.historicalEvidence?.length > 0);
      for (const ref of desc.evidence.evidenceRefs) {
        assert.equal(existsSync(join(ROOT, ref)), true, `Missing evidence ref ${ref} for ${id}`);
      }
    }

    const wp = defaultRuntimeRegistry.get('wordpress-playground');
    assert.equal(wp.supportLevel, 'experimental');
    assert.equal(defaultRuntimeRegistry.hasAdapter('wordpress-playground'), true);
    assert.equal(wp.assetIntegrity.hashesVerified, true);
    assert.equal(wp.assetIntegrity.hashAlgorithm, 'sha256');

    const implementedExperimentalIds = [
      'webcontainer',
      'wasmer-js',
      'pyodide',
      'micropython-wasm',
      'php-wasm',
      'wordpress-playground',
      'ruby-wasm',
      'jq-wasm',
      'webr',
      'wasmoon',
      'fengari',
      'quickjs-wasm',
      'swi-prolog-wasm',
      'sqlite-wasm',
      'pglite',
      'duckdb-wasm',
    ];
    for (const id of implementedExperimentalIds) {
      const desc = defaultRuntimeRegistry.get(id);
      assert.equal(desc.supportLevel, 'experimental', `Expected ${id} experimental`);
    }
    const plannedIds = EXPECTED_IDS.filter((id) => !implementedExperimentalIds.includes(id));
    for (const id of plannedIds) {
      const desc = defaultRuntimeRegistry.get(id);
      assert.ok(['planned', 'experimental'].includes(desc.supportLevel));
    }
  });

  test('3. Registry rejects duplicate IDs, non-browser modes, fake verified flags, and planned factories', () => {
    const reg = new UniversalRuntimeRegistry();
    const base = RUNTIME_DESCRIPTORS.find((d) => d.id === 'jq-wasm');
    reg.register(base);

    assert.throws(
      () => reg.register(base),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'DUPLICATE_RUNTIME_ID',
    );

    assert.throws(
      () => reg.register({ ...base, id: 'remote-bad', executionMode: 'remote' }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'INVALID_DESCRIPTOR',
    );

    assert.throws(
      () =>
        reg.register({
          ...base,
          id: 'fake-verified',
          supportLevel: 'verified-full',
          evidence: {
            testedVersions: ['1.0.0'],
            testedBrowsers: ['Chromium'],
            verificationMethod: 'source-inspection',
            evidenceRefs: ['README.md'],
          },
        }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'INVALID_DESCRIPTOR',
    );

    assert.throws(
      () =>
        reg.register({
          ...base,
          id: 'fake-partial',
          supportLevel: 'verified-partial',
          evidence: {
            testedVersions: [],
            testedBrowsers: [],
            verificationMethod: 'none',
            evidenceRefs: [],
          },
        }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'INVALID_DESCRIPTOR',
    );

    assert.throws(
      () =>
        reg.register({
          ...base,
          id: 'unit-only-partial',
          supportLevel: 'verified-partial',
          evidence: {
            testedVersions: ['1.0.0'],
            testedBrowsers: ['Chromium'],
            verificationMethod: 'unit-test',
            evidenceRefs: ['scripts/mr01-runtime-registry-tests.mjs'],
          },
        }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'INVALID_DESCRIPTOR',
    );

    const planned = { ...base, id: 'planned-factory-check', supportLevel: 'planned' };
    assert.throws(
      () => reg.register(planned, async () => { throw new Error('should not run'); }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'INVALID_DESCRIPTOR',
    );

    assert.throws(
      () =>
        reg.register({
          ...base,
          id: 'bad-hash',
          assetIntegrity: { pinningStrategy: 'commit-pinned-sha256', hashesVerified: true },
        }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'INVALID_DESCRIPTOR',
    );
  });

  test('4. Version lookup, category/language/framework filters, capability queries, and defensive cloning', () => {
    assert.equal(defaultRuntimeRegistry.getByVersion('pyodide', '0.27.8')?.id, 'pyodide');
    assert.equal(defaultRuntimeRegistry.getByVersion('pyodide', '9.9.9'), undefined);

    const dbIds = defaultRuntimeRegistry.getByCategory('database').map((d) => d.id).sort();
    assert.deepEqual(dbIds, ['duckdb-wasm', 'pglite', 'sqlite-wasm']);

    const pyIds = defaultRuntimeRegistry.getByLanguage('Python').map((d) => d.id).sort();
    assert.deepEqual(pyIds, ['micropython-wasm', 'pyodide']);

    const luaIds = defaultRuntimeRegistry.getByLanguage('lua').map((d) => d.id).sort();
    assert.deepEqual(luaIds, ['fengari', 'wasmoon']);

    const wpIds = defaultRuntimeRegistry.getByFramework('WordPress').map((d) => d.id);
    assert.deepEqual(wpIds, ['wordpress-playground']);

    const devServerIds = defaultRuntimeRegistry
      .queryCapabilities((caps) => caps.framework.devServer)
      .map((d) => d.id);
    assert.deepEqual(devServerIds, ['webcontainer']);

    const sqlIds = defaultRuntimeRegistry
      .queryCapabilities((caps) => caps.database.sql)
      .map((d) => d.id)
      .sort();
    assert.deepEqual(sqlIds, ['duckdb-wasm', 'pglite', 'php-wasm', 'sqlite-wasm', 'wordpress-playground']);

    // Mutating returned descriptor must not affect registry state.
    const fetched = defaultRuntimeRegistry.get('pyodide');
    fetched.name = 'MUTATED';
    fetched.capabilities.language.languages.push('evil');
    assert.equal(defaultRuntimeRegistry.get('pyodide').name, 'Pyodide');
    assert.equal(defaultRuntimeRegistry.get('pyodide').capabilities.language.languages.includes('evil'), false);
  });

  test('5. Registry inspection is strictly lazy; planned engines throw ENGINE_NOT_IMPLEMENTED', async () => {
    const reg = new UniversalRuntimeRegistry();
    const base = RUNTIME_DESCRIPTORS.find((d) => d.id === 'jq-wasm');
    let factoryCalls = 0;
    reg.register(base, async () => {
      factoryCalls += 1;
      return loadJqBridge(base);
    });

    reg.getAll();
    reg.get('jq-wasm');
    reg.getByVersion('jq-wasm', base.version);
    reg.getByCategory('data-tool');
    reg.getByLanguage('jq');
    reg.queryCapabilities((c) => c.engine.execution);
    reg.checkLicenseGate('jq-wasm');
    assert.equal(factoryCalls, 0);

    const adapter = await reg.loadAdapter('jq-wasm');
    assert.equal(factoryCalls, 1);
    assert.equal(adapter.id, 'jq-wasm');

    reg.register({
      ...base,
      id: 'planned-test-engine',
      name: 'Planned Test Engine',
      supportLevel: 'planned',
    });

    await assert.rejects(
      () => reg.loadAdapter('planned-test-engine'),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'ENGINE_NOT_IMPLEMENTED',
    );

    await assert.rejects(
      () => defaultRuntimeRegistry.loadAdapter('does-not-exist'),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'UNSUPPORTED_RUNTIME',
    );
  });

  test('6. Licensing gate and MR-00 trust policy enforcement', async () => {
    const wcGate = defaultRuntimeRegistry.checkLicenseGate('webcontainer');
    assert.equal(wcGate.requiresReview, true);
    assert.equal(wcGate.commercialUseStatus, 'review-required');

    await assert.rejects(
      () => defaultRuntimeRegistry.loadAdapter('webcontainer', { requireApprovedLicense: true }),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'LICENSE_REVIEW_REQUIRED',
    );

    // Restricted commercial license must always be denied.
    const reg = new UniversalRuntimeRegistry();
    const restrictedDesc = {
      ...RUNTIME_DESCRIPTORS.find((d) => d.id === 'jq-wasm'),
      id: 'restricted-engine',
      license: {
        spdx: 'Proprietary-Restricted',
        commercialUseStatus: 'restricted',
        redistributionStatus: 'restricted',
        upstreamSource: 'https://example.com',
        reviewDate: '2026-12-19',
      },
    };
    reg.register(restrictedDesc, async () => loadJqBridge(restrictedDesc));
    assert.equal(reg.checkLicenseGate('restricted-engine').allowed, false);
    await assert.rejects(
      () => reg.loadAdapter('restricted-engine'),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'LICENSE_REVIEW_REQUIRED',
    );

    // Remote execution and passive detection always denied.
    const remoteAuth = defaultRuntimeRegistry.authorizeRuntimeExecution('pyodide', {
      projectId: 'p1',
      intent: 'remote-exec',
    });
    assert.equal(remoteAuth.allowed, false);
    assert.equal(remoteAuth.errorCode, 'REMOTE_EXECUTION_DISABLED');

    const detectAuth = defaultRuntimeRegistry.authorizeRuntimeExecution('pyodide', {
      projectId: 'p1',
      intent: 'auto-detect',
    });
    assert.equal(detectAuth.allowed, false);

    // Untrusted imported project blocked via MR-00 runtimeTrustRegistry.
    runtimeTrustRegistry.clear();
    const untrustedAuth = defaultRuntimeRegistry.authorizeRuntimeExecution('pyodide', {
      projectId: 'untrusted-mr01',
      intent: 'native-run',
      trustLevel: 'untrusted',
      files: [{ path: 'main.py', content: 'print(1)', language: 'python' }],
    });
    assert.equal(untrustedAuth.allowed, false);
    assert.equal(untrustedAuth.errorCode, 'EXECUTION_DENIED_UNTRUSTED');
  });

  test('7. Integrated bridge adapters implement all 13 contract methods and return typed capability errors', async () => {
    const jqDesc = defaultRuntimeRegistry.get('jq-wasm');
    const jqAdapter = await loadJqBridge(jqDesc);
    for (const method of ADAPTER_METHODS) {
      assert.equal(typeof jqAdapter[method], 'function', `jqAdapter missing ${method}`);
    }

    const session = {
      sessionId: 'sess-1',
      runtimeId: 'jq-wasm',
      version: jqDesc.version,
      projectId: 'untrusted-jq',
      status: 'created',
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    };

    await assert.rejects(
      () => jqAdapter.snapshotState(session),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'CAPABILITY_UNSUPPORTED',
    );

    await assert.rejects(
      () => jqAdapter.installAssets(),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'CAPABILITY_UNSUPPORTED',
    );

    runtimeTrustRegistry.setTrust('untrusted-jq', 'untrusted', { userConsented: false });
    const execRes = await jqAdapter.execute(session, {
      projectId: 'untrusted-jq',
      runtimeId: 'jq-wasm',
      query: '.',
    });
    assert.equal(execRes.ok, false);
    assert.equal(execRes.error?.runtimeCode, 'EXECUTION_DENIED_UNTRUSTED');

    const wcDesc = defaultRuntimeRegistry.get('webcontainer');
    const wcAdapter = createWebContainerBridgeAdapter(wcDesc);
    for (const method of ADAPTER_METHODS) {
      assert.equal(typeof wcAdapter[method], 'function', `wcAdapter missing ${method}`);
    }

    const probe = await wcAdapter.probe();
    assert.equal(probe.available, false);
    assert.match(probe.reason || '', /cross-origin isolation|secure context|SharedArrayBuffer/i);

    await assert.rejects(
      () => wcAdapter.installAssets(),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'CAPABILITY_UNSUPPORTED',
    );
    await assert.rejects(
      () => wcAdapter.snapshotState(session),
      (err) => err instanceof RuntimeError && err.runtimeCode === 'CAPABILITY_UNSUPPORTED',
    );

    const diag = wcAdapter.getDiagnostics();
    assert.equal(diag.executionMode, 'browser-only');
    assert.equal(diag.runtimeId, 'webcontainer');
  });
});

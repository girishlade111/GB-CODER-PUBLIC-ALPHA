/**
 * MR-03 Targeted Verification Suite — Deterministic Runtime Resolver,
 * Compatibility Evaluator, Ranker, Preferences & Updated MR-01 Verification Gate.
 *
 * Usage: node scripts/mr03-runtime-resolver-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(process.cwd());
const tempDir = mkdtempSync(join(tmpdir(), 'gbcoder-mr03-'));

let fetchCalls = 0;
globalThis.fetch = async () => {
  fetchCalls += 1;
  throw new Error('Network calls are forbidden during passive MR-03 resolution');
};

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
  crossOriginIsolated: true,
  isSecureContext: true,
};

const outfile = join(tempDir, 'mr03-bundle.mjs');
await esbuild.build({
  stdin: {
    contents: `
      export * from './src/services/runtime/index.ts';
      export { runtimeTrustRegistry } from './src/services/webcontainer/runtimeTrust.ts';
    `,
    resolveDir: ROOT,
    sourcefile: 'mr03-entry.ts',
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile,
  logLevel: 'silent',
});

const {
  UniversalRuntimeRegistry,
  defaultRuntimeRegistry,
  RUNTIME_DESCRIPTORS,
  WorkspaceScanner,
  ProjectGraphBuilder,
  CompatibilityEvaluator,
  DeterministicRanker,
  RuntimePreferencesStore,
  RuntimeResolver,
  runtimeTrustRegistry,
} = await import(pathToFileURL(outfile).href);

after(() => {
  runtimeTrustRegistry.clear();
  rmSync(tempDir, { recursive: true, force: true });
});

const FULL_ENV = {
  secureContext: true,
  crossOriginIsolated: true,
  sharedArrayBuffer: true,
  webAssembly: true,
  webWorkers: true,
  opfsAvailable: true,
};

const NO_COOP_ENV = {
  secureContext: true,
  crossOriginIsolated: false,
  sharedArrayBuffer: false,
  webAssembly: true,
  webWorkers: true,
};

const f = (path, content = '', language = 'plaintext') => ({ path, content, language });

function makeVerifiedEngine(overrides) {
  const base = RUNTIME_DESCRIPTORS.find((d) => d.id === 'pyodide');
  return {
    ...base,
    supportLevel: 'verified-full',
    license: {
      spdx: 'MIT',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      upstreamSource: 'https://example.com',
      reviewDate: '2026-12-19',
    },
    evidence: {
      testedVersions: ['1.0.0'],
      testedBrowsers: ['Chromium'],
      verificationMethod: 'browser-e2e',
      evidenceRefs: ['scripts/mr03-runtime-resolver-tests.mjs'],
    },
    ...overrides,
  };
}

describe('MR-03 — Deterministic Runtime Resolver & Selection', () => {
  test('1. Hard filters reject COOP/COEP missing, container-only, and restricted licenses before ranking', () => {
    const webScan = WorkspaceScanner.scan({
      projectId: 'wc-test',
      files: [
        f('package.json', JSON.stringify({ name: 'web', scripts: { dev: 'vite' }, dependencies: { react: '^18' } }), 'json'),
        f('src/main.tsx', 'console.log(1)', 'typescript'),
      ],
    });
    const graph = ProjectGraphBuilder.build(webScan);
    const devTarget = graph.runTargets.find((t) => t.name === 'dev');

    const noCoop = RuntimeResolver.resolveTarget('wc-test', devTarget, {
      environment: NO_COOP_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    assert.equal(noCoop.status, 'unsupported');
    assert.equal(noCoop.selectedEngineId, null);
    assert.ok(noCoop.rejectedCandidates.some((r) => r.engineId === 'webcontainer' && r.rejectionReasons.some((x) => x.code === 'COOP_COEP_MISSING')));

    const licenseStrict = RuntimeResolver.resolveTarget('wc-test', devTarget, {
      environment: FULL_ENV,
      requireApprovedLicense: true,
      preferences: new RuntimePreferencesStore(),
    });
    assert.equal(licenseStrict.status, 'unsupported');
    assert.ok(licenseStrict.rejectedCandidates.some((r) => r.engineId === 'webcontainer' && r.rejectionReasons.some((x) => x.code === 'LICENSE_REVIEW_REQUIRED')));

    const dockerScan = WorkspaceScanner.scan({
      projectId: 'docker-test',
      files: [
        f('Dockerfile', 'FROM node:22'),
        f('package.json', JSON.stringify({ name: 'd', scripts: { start: 'node index.js' } }), 'json'),
      ],
    });
    const dockerRes = RuntimeResolver.resolveFromScan(dockerScan, {
      environment: FULL_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    assert.equal(dockerRes.hasUnsupportedTargets, true);
    assert.ok(dockerRes.targets.every((t) => t.status === 'unsupported'));
  });

  test('2. Deterministic ranking, explainable breakdowns, cache bonus, and stable tie-breaking', () => {
    const reg = new UniversalRuntimeRegistry();
    const engA = makeVerifiedEngine({ id: 'py-alpha', name: 'Py Alpha' });
    const engB = makeVerifiedEngine({ id: 'py-beta', name: 'Py Beta' });
    const dummyFactory = async () => { throw new Error('must never be invoked during resolution'); };
    reg.register(engB, dummyFactory);
    reg.register(engA, dummyFactory);

    const scan = WorkspaceScanner.scan({
      projectId: 'tie',
      files: [f('main.py', 'print(1)', 'python')],
    });
    const target = ProjectGraphBuilder.build(scan, reg).runTargets[0];
    const entries = reg.getAll().map((descriptor) => ({
      descriptor,
      evaluation: CompatibilityEvaluator.evaluate(target, descriptor, { environment: FULL_ENV, hasAdapter: true }),
    }));

    const ranked1 = DeterministicRanker.rank(entries);
    assert.equal(ranked1[0].engineId, 'py-alpha');
    assert.equal(ranked1[1].engineId, 'py-beta');
    assert.equal(ranked1[0].score, ranked1[1].score);
    assert.ok(ranked1[0].scoreBreakdown.supportEvidence === 40);

    // Cache bonus deterministically boosts py-beta above py-alpha
    const rankedCached = DeterministicRanker.rank(entries, { cachedEngineIds: ['py-beta'] });
    assert.equal(rankedCached[0].engineId, 'py-beta');
    assert.equal(rankedCached[0].scoreBreakdown.cacheBonus, 5);

    // Tied top scores force user-selection-required instead of arbitrary pick
    const tiedRes = RuntimeResolver.resolveTarget('tie', target, {
      registry: reg,
      environment: FULL_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    assert.equal(tiedRes.status, 'user-selection-required');
    assert.equal(tiedRes.selectedEngineId, null);
    assert.equal(tiedRes.alternatives.length, 2);
  });

  test('3. Selection behavior: auto-selected, recommended, confirmation-required, planned-only, unsupported', () => {
    const reg = new UniversalRuntimeRegistry();
    const dummyFactory = async () => { throw new Error('must never load'); };
    reg.register(makeVerifiedEngine({ id: 'py-one', name: 'Py One' }), dummyFactory);

    const pyScan = WorkspaceScanner.scan({ projectId: 'auto', files: [f('main.py', 'print(1)', 'python')] });
    const autoTarget = ProjectGraphBuilder.build(pyScan, reg).runTargets[0];
    const autoRes = RuntimeResolver.resolveTarget('auto', autoTarget, {
      registry: reg,
      environment: FULL_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    assert.equal(autoRes.status, 'auto-selected');
    assert.equal(autoRes.selectedEngineId, 'py-one');
    assert.equal(autoRes.compatibilityLevel, 'verified');
    assert.equal(autoRes.executedCode, false);

    // Add second verified engine with lower resource score -> recommended + alternatives
    reg.register(
      makeVerifiedEngine({
        id: 'py-heavy',
        name: 'Py Heavy',
        resourceCost: { initialDownloadTier: 'very-large', memoryTier: 'very-high', coldStartTier: 'slow' },
      }),
      dummyFactory,
    );
    const recTarget = ProjectGraphBuilder.build(pyScan, reg).runTargets[0];
    const recRes = RuntimeResolver.resolveTarget('auto', recTarget, {
      registry: reg,
      environment: FULL_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    assert.equal(recRes.status, 'recommended');
    assert.equal(recRes.selectedEngineId, 'py-one');
    assert.equal(recRes.alternatives[0].engineId, 'py-heavy');

    // Default registry has experimental Pyodide -> confirmation-required
    const expRes = RuntimeResolver.resolveTarget(
      'exp-py',
      ProjectGraphBuilder.build(pyScan, defaultRuntimeRegistry).runTargets[0],
      { environment: FULL_ENV, preferences: new RuntimePreferencesStore() },
    );
    assert.equal(expRes.status, 'confirmation-required');
    assert.ok(['pyodide', 'micropython-wasm'].includes(expRes.selectedEngineId));
    assert.ok(expRes.limitations.length > 0);

    // Ruby project resolves to ruby-wasm (experimental, confirmation-required)
    const rbScan = WorkspaceScanner.scan({ projectId: 'rb', files: [f('Gemfile', 'gem "rails"'), f('app.rb', 'puts 1', 'ruby')] });
    const rbRes = RuntimeResolver.resolveFromScan(rbScan, { environment: FULL_ENV, preferences: new RuntimePreferencesStore() });
    assert.ok(rbRes.targets.some((t) => t.selectedEngineId === 'ruby-wasm' || t.status === 'planned-only'));
  });

  test('4. SQL dialect-based database selection rejects mismatched dialects', () => {
    const pgScan = WorkspaceScanner.scan({
      projectId: 'pg-app',
      files: [
        f('requirements.txt', 'psycopg2-binary==2.9.9\n'),
        f('schema.sql', 'CREATE TABLE items (id SERIAL PRIMARY KEY);', 'sql'),
      ],
    });
    const pgGraph = ProjectGraphBuilder.build(pgScan);
    const dbTarget = pgGraph.runTargets.find((t) => t.kind === 'database');
    const pgRes = RuntimeResolver.resolveTarget('pg-app', dbTarget, {
      environment: FULL_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    assert.ok(['user-selection-required', 'confirmation-required', 'planned-only'].includes(pgRes.status));
    const pgCandidateIds = [
      ...pgRes.plannedCandidates.map((c) => c.engineId),
      ...pgRes.alternatives.map((c) => c.engineId),
      ...(pgRes.selectedEngineId ? [pgRes.selectedEngineId] : []),
    ];
    assert.ok(pgCandidateIds.includes('pglite'));
    assert.ok(pgRes.rejectedCandidates.some((r) => r.engineId === 'sqlite-wasm' && r.rejectionReasons.some((x) => x.code === 'DIALECT_MISMATCH')));
    assert.ok(pgRes.rejectedCandidates.some((r) => r.engineId === 'duckdb-wasm' && r.rejectionReasons.some((x) => x.code === 'DIALECT_MISMATCH')));
  });

  test('5. Preference hierarchy, reset, staleness invalidation, and gate non-bypass', () => {
    runtimeTrustRegistry.clear();
    const prefs = new RuntimePreferencesStore();
    const reg = new UniversalRuntimeRegistry();
    const dummyFactory = async () => { throw new Error('must never load'); };
    reg.register(makeVerifiedEngine({ id: 'py-a', name: 'Py A' }), dummyFactory);
    reg.register(
      makeVerifiedEngine({
        id: 'py-b',
        name: 'Py B',
        resourceCost: { initialDownloadTier: 'very-large', memoryTier: 'very-high', coldStartTier: 'slow' },
      }),
      dummyFactory,
    );

    const scan = WorkspaceScanner.scan({ projectId: 'pref-proj', files: [f('main.py', 'print(1)', 'python')] });
    const target = ProjectGraphBuilder.build(scan, reg).runTargets[0];

    // target override > subproject > project
    prefs.setPreference({ projectId: 'pref-proj', engineId: 'py-a', configHash: 'hash-v1' });
    prefs.setPreference({ projectId: 'pref-proj', subprojectId: target.subprojectId, targetId: target.id, engineId: 'py-b', configHash: 'hash-v1', source: 'user-override' });

    const withOverride = RuntimeResolver.resolveTarget('pref-proj', target, {
      registry: reg,
      preferences: prefs,
      environment: FULL_ENV,
      configHash: 'hash-v1',
    });
    assert.equal(withOverride.selectedEngineId, 'py-b');
    assert.equal(withOverride.appliedPreference?.scope, 'target');

    // Stale config hash invalidates preference
    const stale = RuntimeResolver.resolveTarget('pref-proj', target, {
      registry: reg,
      preferences: prefs,
      environment: FULL_ENV,
      configHash: 'hash-v2',
    });
    assert.equal(stale.appliedPreference, null);
    assert.ok(stale.stalePreferenceWarning);
    assert.equal(stale.selectedEngineId, 'py-a');

    // Reset target override falls back to project preference
    prefs.resetPreference({ projectId: 'pref-proj', subprojectId: target.subprojectId, targetId: target.id });
    const afterReset = RuntimeResolver.resolveTarget('pref-proj', target, {
      registry: reg,
      preferences: prefs,
      environment: FULL_ENV,
      configHash: 'hash-v1',
    });
    assert.equal(afterReset.selectedEngineId, 'py-a');

    // Override cannot bypass compatibility or trust gates
    prefs.setPreference({ projectId: 'pref-proj', targetId: target.id, subprojectId: target.subprojectId, engineId: 'sqlite-wasm', configHash: 'hash-v1' });
    const badCompat = RuntimeResolver.resolveTarget('pref-proj', target, {
      registry: reg,
      preferences: prefs,
      environment: FULL_ENV,
      configHash: 'hash-v1',
    });
    assert.equal(badCompat.appliedPreference, null);
    assert.ok(badCompat.overrideRejectedReason);

    prefs.setPreference({ projectId: 'untrusted-pref', targetId: target.id, subprojectId: target.subprojectId, engineId: 'py-b', configHash: 'hash-v1' });
    runtimeTrustRegistry.setTrust('untrusted-pref', 'untrusted', { userConsented: false });
    const untrustedRes = RuntimeResolver.resolveTarget('untrusted-pref', target, {
      registry: reg,
      preferences: prefs,
      environment: FULL_ENV,
      trustLevel: 'untrusted',
      configHash: 'hash-v1',
    });
    assert.equal(untrustedRes.trustAllowed, false);
    assert.equal(untrustedRes.appliedPreference, null);
    assert.match(untrustedRes.overrideRejectedReason || '', /trust/i);
  });

  test('6. Mixed Node/Python monorepo resolves targets independently with native dep warnings and zero fetch', () => {
    const scan = WorkspaceScanner.scan({
      projectId: 'mono-resolve',
      sourceKind: 'github',
      files: [
        f('pnpm-workspace.yaml', 'packages:\n  - apps/*\n  - services/*\n', 'yaml'),
        f('apps/web/package.json', JSON.stringify({ name: '@m/web', scripts: { dev: 'vite' }, dependencies: { react: '^18' } }), 'json'),
        f('services/api/requirements.txt', 'torch==2.5.0\n'),
        f('services/api/main.py', 'print("ml")', 'python'),
      ],
    });
    const res = RuntimeResolver.resolveFromScan(scan, {
      environment: FULL_ENV,
      preferences: new RuntimePreferencesStore(),
    });
    const webDev = res.targets.find((t) => t.subprojectId === 'sub:apps/web' && t.targetName === 'dev');
    const pyMain = res.targets.find((t) => t.subprojectId === 'sub:services/api' && t.targetName === 'services/api/main.py');
    assert.ok(webDev, `Expected webDev target, got: ${JSON.stringify(res.targets.map((t) => ({ sub: t.subprojectId, name: t.targetName })))}`);
    assert.ok(pyMain, `Expected pyMain target, got: ${JSON.stringify(res.targets.map((t) => ({ sub: t.subprojectId, name: t.targetName })))}`);

    assert.equal(webDev.selectedEngineId, 'webcontainer');
    assert.equal(webDev.status, 'confirmation-required');
    assert.ok(
      ['pyodide', 'micropython-wasm'].includes(pyMain.selectedEngineId),
      `Expected pyodide or micropython-wasm for Python script, got ${pyMain.selectedEngineId}`,
    );
    assert.equal(pyMain.status, 'confirmation-required');
    assert.equal(pyMain.compatibilityLevel, 'experimental');
    assert.equal(pyMain.trustAllowed, false);
    assert.equal(res.executedCode, false);
    assert.equal(res.networkRequests, 0);
    assert.equal(fetchCalls, 0);
  });
});

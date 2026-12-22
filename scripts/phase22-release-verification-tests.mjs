/**
 * Phase 22 Release Readiness & Regression Verification Suite
 *
 * Verifies:
 * 1. WordPress SQLite & Core URLs in phpWorkerAdapter.ts are pinned to an immutable
 *    commit SHA (zero floating @trunk references) and enforce SHA-256 + byte-size
 *    integrity checks (including pure-JS SHA-256 fallback for opaque-origin sandboxes).
 * 2. Proprietary commercial Highcharts preset is removed from externalLibraryService.ts.
 * 3. Unused @lmnr-ai/lmnr dependency is removed from package.json while laminarService.ts
 *    continues to compile and degrade cleanly as an optional server-only hook.
 * 4. Root THIRD_PARTY_NOTICES.md and distributed build notice files exist.
 * 5. All 150 active templates (8 bundled + 78 external + 64 websites, 0 planned)
 *    pass registry validation and path safety.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildSync } from 'esbuild';

const tempDir = mkdtempSync(join(tmpdir(), 'gb-p22-unit-'));

function bundleTs(entryPath, outName) {
  const outfile = join(tempDir, outName);
  buildSync({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    banner: {
      js: `
        const __g = globalThis;
        if (!__g.window) __g.window = __g;
        if (!__g.location) __g.location = { origin: 'http://localhost:4173', hostname: 'localhost' };
        if (!__g.document) __g.document = { baseURI: 'http://localhost:4173/app/' };
      `,
    },
  });
  return import(`file://${outfile.replace(/\\/g, '/')}`);
}

const [phpMod, extLibMod, laminarMod, registryMod] = await Promise.all([
  bundleTs('src/services/nativeRuntime/adapters/phpWorkerAdapter.ts', 'php.mjs'),
  bundleTs('src/services/externalLibraryService.ts', 'extlib.mjs'),
  bundleTs('src/services/laminarService.ts', 'laminar.mjs'),
  bundleTs('src/services/templates/unifiedTemplateRegistry.ts', 'registry.mjs'),
]);

test.after(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

test('01: WordPress SQLite & Core dependencies are pinned to immutable commit with SHA-256 verification', () => {
  const src = readFileSync('src/services/nativeRuntime/adapters/phpWorkerAdapter.ts', 'utf8');
  assert.ok(!src.includes('wordpress-playground@trunk'), 'Must never reference floating @trunk branch');
  assert.match(src, /WP_PLAYGROUND_BUILDS_COMMIT\s*=\s*'5a816ff19c73305fcb917c56abdb7d048440a825'/);
  assert.match(src, /746ab8f34c88354cf3d41f30b81d88c5df16560f6831ed3f357e86f665d84605/);
  assert.match(src, /eee1e6b00b3886a6b387229323ee311960ff61502aebdb3ef03e06eb78b4fc87/);
  assert.match(src, /sha256HexFallback/);

  // Execute the generated worker script's pure-JS sha256HexFallback logic by extracting it
  const adapter = new phpMod.PhpWorkerAdapter('wordpress');
  assert.equal(adapter.id, 'wordpress');

  const match = src.match(/const sha256HexFallback = \(([\s\S]*?)\r?\n        \};/);
  assert.ok(match, 'sha256HexFallback helper must exist');
  const fn = new Function('bytes', match[1].replace(/^bytes\) => \{/, ''));
  for (const sample of ['', 'abc', 'WordPress SQLite integrity test payload 1234567890!']) {
    const bytes = new Uint8Array(Buffer.from(sample, 'utf8'));
    const expected = createHash('sha256').update(bytes).digest('hex');
    assert.equal(fn(bytes), expected, `Fallback SHA-256 mismatch for "${sample}"`);
  }
});

test('02: Highcharts commercial preset removed from externalLibraryService', () => {
  const popular = extLibMod.externalLibraryService.getPopularLibraries();
  assert.equal(
    popular.some((lib) => lib.name.toLowerCase().includes('highcharts') || lib.url.includes('highcharts')),
    false,
    'Highcharts proprietary preset must not be offered',
  );
  assert.ok(popular.some((lib) => lib.name === 'Chart.js'), 'MIT Chart.js remains available');
});

test('03: Unused @lmnr-ai/lmnr removed from package.json while laminarService degrades safely', async () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(pkg.dependencies['@lmnr-ai/lmnr'], undefined, '@lmnr-ai/lmnr must not be in dependencies');
  laminarMod._resetLaminarStateForTesting();
  await laminarMod.initLaminar();
  assert.equal(laminarMod._isLaminarInitialized(), true);
  const out = await laminarMod.observe({ name: 'p22_noop' }, () => 'ok');
  assert.equal(out, 'ok');
});

test('04: Third-party license notices exist at root and in distributed build output', () => {
  assert.equal(existsSync('LICENSE'), true);
  assert.equal(existsSync('THIRD_PARTY_NOTICES.md'), true);
  const notices = readFileSync('THIRD_PARTY_NOTICES.md', 'utf8');
  for (const term of ['StackBlitz WebContainers', 'monaco-editor', 'Pyodide', 'Remotion', 'GSAP', 'CC-BY-4.0']) {
    assert.ok(notices.includes(term), `THIRD_PARTY_NOTICES.md must document ${term}`);
  }
  for (const distPath of ['dist/LICENSE', 'dist/THIRD_PARTY_NOTICES.md', 'dist/app/LICENSE', 'dist/app/THIRD_PARTY_NOTICES.md']) {
    assert.equal(existsSync(distPath), true, `Missing distributed license artifact: ${distPath}`);
  }
});

test('05: All 150 active templates pass registry validation with 0 planned entries', () => {
  const stats = registryMod.unifiedTemplateRegistry.getStats();
  assert.ok(stats.totalActive >= 150, `Expected >= 150 active templates, got ${stats.totalActive}`);
  assert.equal(stats.totalAll, stats.totalActive);
  assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
  const bundledActual = registryMod.unifiedTemplateRegistry
    .listTemplates({ kind: 'starter', includePlanned: false })
    .filter((t) => t.source !== 'remote').length;
  assert.equal(stats.bundledStarters, bundledActual);
  assert.equal(stats.totalActive, stats.starters + stats.websites);
  assert.equal(stats.starters, stats.bundledStarters + stats.remoteStarters);
  assert.equal(stats.remoteStarters, 78);
  assert.equal(stats.websites, 64);
  assert.equal(stats.planned, 0);
  const all = registryMod.listUnifiedTemplates({ includePlanned: true, includeLegacy: true });
  const validation = registryMod.validateTemplateRegistry(all);
  assert.equal(validation.valid, true, JSON.stringify(validation.issues));
});

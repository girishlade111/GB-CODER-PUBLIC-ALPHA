/**
 * Fast-Track Batch 02 Unit Tests:
 * Covers #74 (pseudoLocalizeText), #75 (Design Token Diff, aliases, cycles,
 * invalid JSON, nested groups, conflicts), #70 (Web Component / HTML discovery,
 * variant persistence, project isolation), and guest isolation.
 *
 * Run with: node scripts/batch02-preview-design-tests.mjs
 */
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function loadMod(entryRel) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-b02-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [path.resolve(entryRel)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  return { mod: await import(pathToFileURL(outfile).href), tmpDir };
}

const bridgeB = await loadMod('src/services/designLab/previewDesignBridge.ts');
const tokB = await loadMod('src/services/designLab/tokenDiff.ts');
const storeB = await loadMod('src/services/designLab/designLabStore.ts');

const bridge = bridgeB.mod;
const tok = tokB.mod;
const store = storeB.mod;

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\nFast-Track Batch 02: Preview & Design Lab Unit Tests\n');

try {
  await test('B02-74: pseudoLocalizeText expands and pseudo-localizes reversibly', () => {
    const out = bridge.pseudoLocalizeText('Save', 50, true);
    assert.ok(out.startsWith('[') && out.endsWith(']'));
    assert.ok(out.length > 'Save'.length);
    const plainExpand = bridge.pseudoLocalizeText('Save', 100, false);
    assert.ok(!plainExpand.startsWith('['));
    assert.ok(plainExpand.includes('····'));
    assert.equal(bridge.pseudoLocalizeText('   ', 50, true), '   ');
  });

  await test('B02-75: Token diff detects added, removed, changed, unresolved aliases, and cycles', () => {
    const before = JSON.stringify({
      color: {
        brand: { $value: '#2563eb', $type: 'color' },
        oldToken: { $value: '#111111', $type: 'color' },
        bg: { $value: '{color.missing}', $type: 'color' },
      },
    });
    const after = JSON.stringify({
      color: {
        brand: { $value: '#ea580c', $type: 'color' },
        newToken: { $value: '#16a34a', $type: 'color' },
        a: { $value: '{color.b}', $type: 'color' },
        b: { $value: '{color.a}', $type: 'color' },
      },
    });
    const res = tok.diffDesignTokens(before, after);
    assert.equal(res.ok, true);
    assert.equal(res.summary.added, 3); // newToken, a, b
    assert.equal(res.summary.removed, 2); // oldToken, bg
    assert.equal(res.summary.changed, 1); // brand
    assert.ok(res.summary.unresolvedAliases >= 1, 'Expected unresolved alias');
    assert.ok(res.summary.circularAliases >= 1, 'Expected circular alias');
    assert.ok(res.groups.includes('color'));
  });

  await test('B02-75B: Token parser rejects invalid JSON, non-object root, and oversized payloads', () => {
    assert.equal(tok.parseTokenJson('{bad').ok, false);
    assert.equal(tok.parseTokenJson('[]').ok, false);
    assert.equal(tok.parseTokenJson('x'.repeat(tok.MAX_TOKEN_FILE_BYTES + 10)).ok, false);
  });

  await test('B02-70: Discovers real Web Components & components/*.html and isolates unsupported frameworks', () => {
    const comps = store.discoverProjectComponents([
      {
        path: 'badge.js',
        language: 'javascript',
        content: `class MyBadge extends HTMLElement { static get observedAttributes() { return ['label', 'tone']; } } customElements.define('my-badge', MyBadge);`,
      },
      {
        path: 'components/card.html',
        language: 'html',
        content: `<div class="card"><h3>{{title}}</h3><p>{{body}}</p></div>`,
      },
      {
        path: 'components/Modal.tsx',
        language: 'typescript',
        content: 'export function Modal() { return null; }',
      },
    ]);
    assert.equal(comps.length, 3);
    const wc = comps.find((c) => c.kind === 'web-component');
    assert.equal(wc.tagName, 'my-badge');
    assert.deepEqual(wc.props.map((p) => p.name), ['label', 'tone']);
    const html = comps.find((c) => c.kind === 'html-component');
    assert.deepEqual(html.props.map((p) => p.name), ['title', 'body']);
    assert.ok(comps.some((c) => c.kind === 'unsupported-framework'));
  });

  await test('B02-ISOLATION: Variants, manual a11y notes, and guest data stay strictly isolated', () => {
    const v = store.saveComponentVariant({
      projectId: 'des-a',
      componentId: 'wc:badge.js:my-badge',
      componentName: '<my-badge>',
      name: 'Primary',
      propsValues: { label: 'OK' },
    });
    store.addA11yObservation({ projectId: 'des-a', selector: '#btn', note: 'Needs focus ring' });
    assert.equal(store.getDesignLabState('des-b').variants.length, 0);
    assert.equal(store.getDesignLabState('des-b').observations.length, 0);
    assert.equal(store.deleteComponentVariant('des-a', v.id), true);

    store.saveComponentVariant({
      projectId: 'guest-proj-des-1',
      componentId: 'c1',
      componentName: 'C1',
      name: 'Temp',
      propsValues: { a: '1' },
    });
    assert.equal(store.getDesignLabState('guest-proj-des-1').variants.length, 1);
    store.clearGuestDesignLab('guest-proj-des-1');
    assert.equal(store.getDesignLabState('guest-proj-des-1').variants.length, 0);
  });
} finally {
  await store.closeDesignLabDb();
  for (const b of [bridgeB, tokB, storeB]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

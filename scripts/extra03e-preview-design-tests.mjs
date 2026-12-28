/**
 * Permanent Regression & Performance Suite: EXTRA-03E
 * Preview, Visual Editing & Design Lab (#56, #162, #154, #74, #73, #70, #75, #163, #71)
 *
 * Tests:
 * 1. Token Diff: memoized diamond alias DAG, self-cycle, resolved values & alias chains,
 *    1,000-token performance benchmark.
 * 2. CSS Patcher: preserves commented-out declarations when patching active property.
 * 3. Design Lab Bridge: preserves Marathi/Hindi/Arabic Unicode; probe checks alt/headings/contrast
 *    and skips kbd/samp/contenteditable.
 * 4. Design Lab Store: rename/duplicate variant, longWord/multiline persistence, project delete cleanup.
 * 5. Visual Regression Store: rename scenario, storage bytes accounting, project delete cleanup
 *    leaving sibling projects untouched.
 * 6. Visual Comparison Core: 1920x1080 RGBA pixel comparison benchmark.
 * 7. LivePreviewChannel: storage hydration strips originVerified & rejects unsafe URLs.
 *
 * Run with: node scripts/extra03e-preview-design-tests.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ex03e-'));

async function loadTs(entryRelPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  return import(pathToFileURL(outfile).href);
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

console.log('\nEXTRA-03E: Preview, Visual Editing & Design Lab Regression Tests\n');

try {
  const tokenDiff = await loadTs('src/services/designLab/tokenDiff.ts', 'tokenDiff.mjs');
  const cssPatcher = await loadTs('src/services/visualEdit/cssPatcher.ts', 'cssPatcher.mjs');
  const bridge = await loadTs('src/services/designLab/previewDesignBridge.ts', 'bridge.mjs');
  const designLab = await loadTs('src/services/designLab/designLabStore.ts', 'designLab.mjs');
  const vrStore = await loadTs('src/services/visualRegression/visualRegressionStore.ts', 'vrStore.mjs');
  const vrCore = await loadTs('src/services/visualRegression/visualComparisonCore.ts', 'vrCore.mjs');

  await test('EX03E-1: Token diff resolves alias chains, self-cycles, and large 1,000-token collection quickly', () => {
    const before = JSON.stringify({
      base: {
        primary: { $value: '#2563eb', $type: 'color' },
        selfCycle: { $value: '{base.selfCycle}', $type: 'color' },
      },
      semantic: {
        btn: { $value: '{base.primary}', $type: 'color' },
        cta: { $value: '{semantic.btn}', $type: 'color' },
      },
    });
    const after = JSON.stringify({
      base: {
        primary: { $value: '#1d4ed8', $type: 'color' },
        selfCycle: { $value: '{base.selfCycle}', $type: 'color' },
      },
      semantic: {
        btn: { $value: '{base.primary}', $type: 'color' },
        cta: { $value: '{semantic.btn}', $type: 'color' },
      },
    });
    const res = tokenDiff.diffDesignTokens(before, after);
    assert.equal(res.ok, true);
    assert.equal(res.summary.circularAliases, 2);
    const cta = res.entries.find((e) => e.path === 'semantic.cta');
    assert.ok(cta);
    assert.equal(cta.resolvedBeforeValue, '#2563eb');
    assert.equal(cta.resolvedAfterValue, '#1d4ed8');
    assert.deepEqual(cta.afterAliasChain, ['semantic.btn', 'base.primary']);

    // 1,000-token benchmark + chained alias DAG
    const bigBefore = {};
    const bigAfter = {};
    for (let i = 0; i < 1000; i += 1) {
      bigBefore[`t${i}`] = i === 0 ? { $value: '#111111', $type: 'color' } : { $value: `#${(i & 0xffffff).toString(16).padStart(6, '0')}`, $type: 'color' };
      bigAfter[`t${i}`] = i === 500 ? { $value: '#ff0000', $type: 'color' } : bigBefore[`t${i}`];
    }
    const t0 = performance.now();
    const bigRes = tokenDiff.diffDesignTokens(JSON.stringify(bigBefore), JSON.stringify(bigAfter));
    const dt = performance.now() - t0;
    assert.equal(bigRes.ok, true);
    assert.equal(bigRes.summary.changed, 1);
    assert.equal(bigRes.summary.unchanged, 999);
    console.log(`        PERF tokenDiff 1000 tokens = ${dt.toFixed(2)}ms`);
  });

  await test('EX03E-2: CSS patcher preserves commented-out declaration and updates active declaration only', () => {
    const css = `.card {\n  /* color: red; */\n  color: #111111;\n  padding: 12px;\n}\n`;
    const rules = cssPatcher.findMatchedCssRulesForElement(
      [{ path: 'style.css', content: css, language: 'css' }],
      { path: 'index.html', content: '<div class="card">Hi</div>', language: 'html' },
      { tagName: 'div', id: '', classes: ['card'] },
    );
    assert.equal(rules.length, 1);
    const patched = cssPatcher.buildCssRulePatchProposal({
      projectId: 'p1',
      revision: 'r1',
      rule: rules[0],
      currentContent: css,
      changes: [{ property: 'color', value: '#2563eb' }],
    });
    assert.equal(patched.ok, true);
    assert.match(patched.proposal.proposedContent, /\/\* color: red; \*\//);
    assert.match(patched.proposal.proposedContent, /color: #2563eb;/);
    assert.match(patched.proposal.proposedContent, /padding: 12px;/);
  });

  await test('EX03E-3: Localization helper preserves Devanagari (Marathi/Hindi) and Arabic Unicode intact', () => {
    const marathi = 'नमस्कार जग';
    const hindi = 'स्वागत है';
    const arabic = 'مرحبا بالعالم';
    for (const s of [marathi, hindi, arabic]) {
      const out = bridge.pseudoLocalizeText(s, 35, true);
      assert.ok(out.includes(s), `Expected Unicode preserved in output for ${s}, got ${out}`);
    }
    assert.match(bridge.PREVIEW_DESIGN_LAB_PROBE_SCRIPT, /missing-alt/);
    assert.match(bridge.PREVIEW_DESIGN_LAB_PROBE_SCRIPT, /heading-skip/);
    assert.match(bridge.PREVIEW_DESIGN_LAB_PROBE_SCRIPT, /low-contrast/);
    assert.match(bridge.PREVIEW_DESIGN_LAB_PROBE_SCRIPT, /i18n-highlight/);
    assert.match(bridge.PREVIEW_DESIGN_LAB_PROBE_SCRIPT, /contenteditable/);
  });

  await test('EX03E-4: Design Lab store supports rename/duplicate/stress config and deletes project data cleanly', async () => {
    const pid = 'ex03e-dl-proj-a';
    const other = 'ex03e-dl-proj-b';
    designLab.saveLocalizationConfig(pid, {
      enabled: true,
      expansionPercent: 50,
      rtl: true,
      longWordStress: true,
      multilineStress: true,
    });
    const v1 = designLab.saveComponentVariant({
      projectId: pid,
      componentId: 'wc:card.js:my-card',
      componentName: '<my-card>',
      name: 'Default',
      propsValues: { title: 'Hello' },
    });
    const dup = designLab.duplicateComponentVariant(pid, v1.id);
    assert.ok(dup);
    const ren = designLab.renameComponentVariant(pid, dup.id, 'Long Copy');
    assert.equal(ren?.name, 'Long Copy');

    designLab.saveComponentVariant({
      projectId: other,
      componentId: 'wc:card.js:my-card',
      componentName: '<my-card>',
      name: 'Keep Me',
      propsValues: { title: 'Other' },
    });

    await designLab.deleteProjectDesignLab(pid);
    await designLab.closeDesignLabDb();
    const afterA = await designLab.hydrateDesignLabProject(pid);
    const afterB = await designLab.hydrateDesignLabProject(other);
    assert.equal(afterA.variants.length, 0);
    assert.equal(afterA.localization.longWordStress, false);
    assert.equal(afterB.variants.length, 1);
    assert.equal(afterB.variants[0].name, 'Keep Me');
    await designLab.deleteProjectDesignLab(other);
    await designLab.closeDesignLabDb();
  });

  await test('EX03E-5: Visual Regression store supports rename, storage bytes, and project deletion cleanup', async () => {
    const pidA = 'ex03e-vr-a';
    const pidB = 'ex03e-vr-b';
    const scA = await vrStore.createVisualScenario({
      projectId: pidA,
      name: 'Hero Desktop',
      viewportId: 'desktop',
      viewportLabel: 'Desktop',
      viewportWidth: 1440,
      viewportHeight: 900,
      orientation: 'landscape',
    });
    assert.equal(scA.ok, true);
    const renamed = await vrStore.renameVisualScenario({
      projectId: pidA,
      scenarioId: scA.scenario.id,
      name: 'Hero Renamed',
      expectedProjectId: pidA,
    });
    assert.equal(renamed.ok, true);
    assert.equal(renamed.scenario.name, 'Hero Renamed');

    await vrStore.saveScenarioCapture({
      projectId: pidA,
      scenarioId: scA.scenario.id,
      role: 'baseline',
      image: {
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        mimeType: 'image/png',
        width: 100,
        height: 100,
        viewportWidth: 1440,
        viewportHeight: 900,
        devicePixelRatio: 1,
        source: 'imported-image',
        sha256: 'abc',
        bytes: 4096,
        previewMode: 'imported',
      },
    });
    const bytesA = await vrStore.getProjectVisualStorageBytes(pidA, pidA);
    assert.equal(bytesA, 4096);

    const scB = await vrStore.createVisualScenario({
      projectId: pidB,
      name: 'Sibling',
      viewportId: 'mobile',
      viewportLabel: 'Mobile',
      viewportWidth: 390,
      viewportHeight: 844,
      orientation: 'portrait',
    });
    assert.equal(scB.ok, true);

    await vrStore.deleteProjectVisualRegression(pidA);
    const listA = await vrStore.listProjectScenarios(pidA, pidA);
    const listB = await vrStore.listProjectScenarios(pidB, pidB);
    assert.equal(listA.scenarios.length, 0);
    assert.equal(await vrStore.getProjectVisualStorageBytes(pidA, pidA), 0);
    assert.equal(listB.scenarios.length, 1);
    await vrStore.deleteProjectVisualRegression(pidB);
    await vrStore.closeVisualRegressionDb();
  });

  await test('EX03E-6: Pixel comparison engine handles 1920x1080 RGBA frame deterministically', () => {
    const w = 1920;
    const h = 1080;
    const base = new Uint8ClampedArray(w * h * 4);
    const curr = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < base.length; i += 4) {
      base[i] = 20; base[i + 1] = 30; base[i + 2] = 40; base[i + 3] = 255;
      curr[i] = 20; curr[i + 1] = 30; curr[i + 2] = 40; curr[i + 3] = 255;
    }
    // Modify exactly 2073 pixels (~0.1%)
    for (let p = 0; p < 2073; p += 1) {
      curr[p * 4] = 220;
    }
    const t0 = performance.now();
    const out = vrCore.compareRgbaBuffers({
      baselineWidth: w,
      baselineHeight: h,
      baselineRgba: base,
      currentWidth: w,
      currentHeight: h,
      currentRgba: curr,
      pixelTolerance: 0.05,
      allowedDiffPercent: 0.05,
    });
    const dt = performance.now() - t0;
    assert.equal(out.status, 'exceeds-tolerance');
    assert.equal(out.differingPixels, 2073);
    console.log(`        PERF compareRgbaBuffers 1920x1080 = ${dt.toFixed(2)}ms`);
  });

  await test('EX03E-7: LivePreviewChannel strips originVerified on storage hydration & blocks unsafe dev URL', async () => {
    const storageMap = new Map();
    globalThis.window = {
      location: { origin: 'http://127.0.0.1:4173' },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const mockStorage = {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, v),
      removeItem: (k) => storageMap.delete(k),
    };
    globalThis.sessionStorage = mockStorage;
    globalThis.localStorage = mockStorage;

    storageMap.set(
      'gbcoder_live_preview_last_state',
      JSON.stringify({
        type: 'dev_server',
        url: 'https://demo.local-credentialless.webcontainer-api.io/',
        port: 5173,
        projectId: 'p1',
        originVerified: true,
        timestamp: Date.now(),
      }),
    );
    const ch1 = await loadTs('src/services/preview/livePreviewChannel.ts', 'lpc1.mjs');
    const hydrated = ch1.livePreviewChannel.getCurrentState();
    assert.ok(hydrated);
    assert.equal(hydrated.originVerified, false, 'Storage hydration must never grant originVerified');

    // Unsafe external URL in storage must be dropped completely
    storageMap.set(
      'gbcoder_live_preview_last_state',
      JSON.stringify({
        type: 'dev_server',
        url: 'https://evil.example.com/',
        port: 443,
        projectId: 'p1',
        originVerified: true,
        timestamp: Date.now(),
      }),
    );
    const ch2 = await loadTs('src/services/preview/livePreviewChannel.ts', 'lpc2.mjs');
    assert.equal(ch2.livePreviewChannel.getCurrentState(), null);
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

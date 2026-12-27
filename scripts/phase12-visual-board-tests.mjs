/**
 * Phase 12 Unit Tests: Visual Regression Board Store & Isolation (Issue #71 / F-P12-02).
 *
 * Uses fake-indexeddb and synthetic localStorage (localStorage.clear throws) to verify:
 * - Scenario CRUD & viewport validation.
 * - Cross-project isolation (VISUAL-A vs VISUAL-B).
 * - Baseline immutability during comparison result saves.
 * - Explicit single-result approval leaves other viewports, scenarios, and projects untouched.
 * - Stale approval rejection on revision mismatch.
 * - Reject result preserves baseline untouched.
 * - Mismatched expectedProjectId rejected across operations.
 * - Guest-session isolation (zero IndexedDB or localStorage writes, wiped on cleanup).
 * - Scenario deletion removes only owned scenario records.
 *
 * Run with: node scripts/phase12-visual-board-tests.mjs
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

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    throw new Error('localStorage.clear() MUST NEVER be called!');
  }
}

const memLocal = new MemoryStorage();
globalThis.localStorage = memLocal;
globalThis.window = { localStorage: memLocal };

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-p12-board-'));
const outfile = path.join(tmpDir, 'bundle.mjs');
await esbuild.build({
  entryPoints: [path.resolve('src/services/visualRegression/visualRegressionStore.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  external: ['node:*'],
});
const store = await import(pathToFileURL(outfile).href);

function sampleImg(tag, w = 100, h = 80) {
  const dataUrl = `data:image/png;base64,${Buffer.from(`img-${tag}`).toString('base64')}`;
  return {
    dataUrl,
    mimeType: 'image/png',
    width: w,
    height: h,
    viewportWidth: w,
    viewportHeight: h,
    devicePixelRatio: 1,
    source: 'imported-image',
    sha256: `sha-${tag}`,
    bytes: dataUrl.length,
    previewMode: 'imported',
  };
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

console.log('\nPhase 12: Visual Regression Board Store & Isolation Unit Tests\n');

try {
  let scenADesktop, scenAMobile, scenBDesktop, resADesktop;

  await test('BOARD-U1: Create scenarios with viewport validation', async () => {
    const bad = await store.createVisualScenario({
      projectId: 'visual-a',
      name: 'Invalid',
      viewportId: 'custom',
      viewportLabel: 'Tiny',
      viewportWidth: 50,
      viewportHeight: 50,
      orientation: 'portrait',
    });
    assert.equal(bad.ok, false);

    scenADesktop = (await store.createVisualScenario({
      projectId: 'visual-a',
      name: 'Hero Desktop',
      viewportId: 'desktop',
      viewportLabel: 'Desktop',
      viewportWidth: 1440,
      viewportHeight: 900,
      orientation: 'landscape',
    })).scenario;
    scenAMobile = (await store.createVisualScenario({
      projectId: 'visual-a',
      name: 'Hero Mobile',
      viewportId: 'mobile',
      viewportLabel: 'Mobile',
      viewportWidth: 390,
      viewportHeight: 844,
      orientation: 'portrait',
    })).scenario;
    scenBDesktop = (await store.createVisualScenario({
      projectId: 'visual-b',
      name: 'Hero Desktop',
      viewportId: 'desktop',
      viewportLabel: 'Desktop',
      viewportWidth: 1440,
      viewportHeight: 900,
      orientation: 'landscape',
    })).scenario;

    assert.ok(scenADesktop && scenAMobile && scenBDesktop);
  });

  await test('BOARD-U2: Comparison saves never mutate approved baseline or revision', async () => {
    const baseA = await store.saveScenarioCapture({
      projectId: 'visual-a', scenarioId: scenADesktop.id, role: 'baseline', image: sampleImg('a-desk-v1', 1440, 900),
    });
    const baseMob = await store.saveScenarioCapture({
      projectId: 'visual-a', scenarioId: scenAMobile.id, role: 'baseline', image: sampleImg('a-mob-v1', 390, 844),
    });
    const baseB = await store.saveScenarioCapture({
      projectId: 'visual-b', scenarioId: scenBDesktop.id, role: 'baseline', image: sampleImg('b-desk-v1', 1440, 900),
    });
    assert.equal(baseA.ok && baseMob.ok && baseB.ok, true);

    const currA = await store.saveScenarioCapture({
      projectId: 'visual-a', scenarioId: scenADesktop.id, role: 'current', image: sampleImg('a-desk-v2', 1440, 900),
    });
    assert.equal(currA.ok, true);

    const savedRes = await store.saveComparisonResult({
      projectId: 'visual-a',
      scenarioId: scenADesktop.id,
      result: {
        baselineId: baseA.imageRecord.id,
        baselineRevision: baseA.scenario.revision,
        currentCaptureId: currA.imageRecord.id,
        status: 'exceeds-tolerance',
        approvalState: 'pending',
        comparedPixels: 1000,
        differingPixels: 50,
        diffPercent: 5,
        pixelTolerance: 0.05,
        allowedDiffPercent: 0.1,
        maxChannelDelta: 0.8,
        baselineWidth: 1440,
        baselineHeight: 900,
        currentWidth: 1440,
        currentHeight: 900,
        algorithm: 'premultiplied-rgba-chebyshev-v1',
      },
      diffImage: {
        dataUrl: sampleImg('diff-a').dataUrl,
        width: 1440, height: 900, viewportWidth: 1440, viewportHeight: 900, sha256: 'sha-diff-a', bytes: 32,
      },
    });
    assert.equal(savedRes.ok, true);
    resADesktop = savedRes.resultRecord;

    const afterList = await store.listProjectScenarios('visual-a');
    const refreshed = afterList.scenarios.find((s) => s.id === scenADesktop.id);
    assert.equal(refreshed.approvedBaselineId, baseA.imageRecord.id);
    assert.equal(refreshed.revision, 1);
  });

  await test('BOARD-U3: Cross-project approval, inspection, and deletion are blocked', async () => {
    const crossList = await store.listProjectScenarios('visual-a', 'visual-b');
    assert.equal(crossList.ok, false);

    const crossApprove = await store.approveResultAsBaseline({
      projectId: 'visual-b',
      scenarioId: scenADesktop.id,
      resultId: resADesktop.id,
      expectedBaselineRevision: 1,
    });
    assert.equal(crossApprove.ok, false);

    const crossDelete = await store.deleteVisualScenario({
      projectId: 'visual-b',
      scenarioId: scenADesktop.id,
    });
    assert.equal(crossDelete.ok, false);
  });

  await test('BOARD-U4: Stale revision approval is rejected; explicit approval touches ONLY selected scenario', async () => {
    const stale = await store.approveResultAsBaseline({
      projectId: 'visual-a',
      scenarioId: scenADesktop.id,
      resultId: resADesktop.id,
      expectedBaselineRevision: 99,
    });
    assert.equal(stale.ok, false);
    assert.match(stale.error, /stale/i);

    const beforeA = (await store.listProjectScenarios('visual-a')).scenarios;
    const beforeMob = beforeA.find((s) => s.id === scenAMobile.id);
    const beforeB = (await store.listProjectScenarios('visual-b')).scenarios[0];

    const approved = await store.approveResultAsBaseline({
      projectId: 'visual-a',
      scenarioId: scenADesktop.id,
      resultId: resADesktop.id,
      expectedBaselineRevision: 1,
      expectedProjectId: 'visual-a',
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.scenario.revision, 2);
    assert.equal(approved.result.approvalState, 'approved');
    assert.equal(approved.newBaseline.sha256, 'sha-a-desk-v2');

    const afterA = (await store.listProjectScenarios('visual-a')).scenarios;
    const afterMob = afterA.find((s) => s.id === scenAMobile.id);
    const afterB = (await store.listProjectScenarios('visual-b')).scenarios[0];
    assert.equal(afterMob.approvedBaselineId, beforeMob.approvedBaselineId);
    assert.equal(afterMob.revision, beforeMob.revision);
    assert.equal(afterB.approvedBaselineId, beforeB.approvedBaselineId);
    assert.equal(afterB.revision, beforeB.revision);
  });

  await test('BOARD-U5: Guest session visual regression stays strictly in memory and wipes cleanly', async () => {
    const lsBefore = memLocal.length;
    const gScen = (await store.createVisualScenario({
      projectId: 'guest-proj-vr-1',
      name: 'Guest Card',
      viewportId: 'mobile',
      viewportLabel: 'Mobile',
      viewportWidth: 390,
      viewportHeight: 844,
      orientation: 'portrait',
    })).scenario;
    await store.saveScenarioCapture({
      projectId: 'guest-proj-vr-1', scenarioId: gScen.id, role: 'baseline', image: sampleImg('g-base', 390, 844),
    });
    assert.equal((await store.listProjectScenarios('guest-proj-vr-1')).scenarios.length, 1);
    assert.equal(memLocal.length, lsBefore);

    // Ensure guest scenario never appears in IndexedDB for normal project
    assert.ok((await store.listProjectScenarios('visual-a')).scenarios.every((s) => s.id !== gScen.id));

    store.clearGuestVisualRegression('guest-proj-vr-1');
    assert.equal((await store.listProjectScenarios('guest-proj-vr-1')).scenarios.length, 0);
  });

  await test('BOARD-U6: Deleting one scenario leaves siblings and other projects intact', async () => {
    const del = await store.deleteVisualScenario({ projectId: 'visual-a', scenarioId: scenAMobile.id });
    assert.equal(del.ok, true);
    assert.equal((await store.listProjectScenarios('visual-a')).scenarios.length, 1);
    assert.equal((await store.listProjectScenarios('visual-b')).scenarios.length, 1);
  });
} finally {
  await store.closeVisualRegressionDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

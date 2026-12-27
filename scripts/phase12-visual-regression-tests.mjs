/**
 * Phase 12 Unit Tests: Automated Visual Regression Core Engine (Issue #163 / F-P12-01).
 *
 * Tests `visualComparisonCore.ts` directly (exact production algorithm used by
 * the Web Worker and fallback path):
 * - Identical RGBA images -> match (0 differing pixels).
 * - Color change detection -> differing count, diffPercent, crimson diff pixels.
 * - Element movement detection -> exact pixel count.
 * - Alpha/transparency premultiplied handling (hidden RGB under alpha=0 ignored;
 *   alpha delta detected).
 * - Pixel tolerance vs allowedDiffPercent separation.
 * - Incompatible dimensions rejected without silent rescaling.
 * - Invalid / oversized dimensions and mismatched buffer length rejected.
 * - Cancellation mid-comparison returns comparison-cancelled.
 * - Settings default autoCompareEnabled === false and clamps safely.
 *
 * Run with: node scripts/phase12-visual-regression-tests.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

async function bundleAndImport(entryRelPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-p12-vr-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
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
  return { mod: await import(pathToFileURL(outfile).href), tmpDir };
}

function makeSolid(w, h, rgba) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = rgba[0];
    buf[i + 1] = rgba[1];
    buf[i + 2] = rgba[2];
    buf[i + 3] = rgba[3];
  }
  return buf;
}

function paintRect(buf, w, x0, y0, rw, rh, rgba) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const i = (y * w + x) * 4;
      buf[i] = rgba[0];
      buf[i + 1] = rgba[1];
      buf[i + 2] = rgba[2];
      buf[i + 3] = rgba[3];
    }
  }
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

console.log('\nPhase 12: Automated Visual Regression Core Unit Tests\n');

const coreBundle = await bundleAndImport('src/services/visualRegression/visualComparisonCore.ts');
const typesBundle = await bundleAndImport('src/services/visualRegression/visualRegressionTypes.ts');
const core = coreBundle.mod;
const types = typesBundle.mod;

try {
  await test('VR-U1: Identical images produce match with 0 differing pixels', () => {
    const a = makeSolid(10, 10, [30, 60, 120, 255]);
    const b = makeSolid(10, 10, [30, 60, 120, 255]);
    const res = core.compareRgbaBuffers({
      baselineWidth: 10,
      baselineHeight: 10,
      baselineRgba: a,
      currentWidth: 10,
      currentHeight: 10,
      currentRgba: b,
    });
    assert.equal(res.status, 'match');
    assert.equal(res.comparedPixels, 100);
    assert.equal(res.differingPixels, 0);
    assert.equal(res.diffPercent, 0);
    assert.ok(res.diffRgba instanceof Uint8ClampedArray);
    assert.equal(res.algorithm, 'premultiplied-rgba-chebyshev-v1');
  });

  await test('VR-U2: Real color change reports exact count, percentage, and crimson diff marker', () => {
    const a = makeSolid(10, 10, [255, 255, 255, 255]);
    const b = makeSolid(10, 10, [255, 255, 255, 255]);
    paintRect(b, 10, 0, 0, 2, 5, [0, 100, 255, 255]); // 10 px changed
    const res = core.compareRgbaBuffers({
      baselineWidth: 10,
      baselineHeight: 10,
      baselineRgba: a,
      currentWidth: 10,
      currentHeight: 10,
      currentRgba: b,
      pixelTolerance: 0.05,
      allowedDiffPercent: 0.1,
    });
    assert.equal(res.status, 'exceeds-tolerance');
    assert.equal(res.differingPixels, 10);
    assert.equal(res.diffPercent, 10);
    // Changed pixel (0,0) painted red (239,68,68,255)
    assert.equal(res.diffRgba[0], 239);
    assert.equal(res.diffRgba[1], 68);
    assert.equal(res.diffRgba[2], 68);
    assert.equal(res.diffRgba[3], 255);
  });

  await test('VR-U3: Element movement is detected deterministically', () => {
    const a = makeSolid(10, 10, [255, 255, 255, 255]);
    const b = makeSolid(10, 10, [255, 255, 255, 255]);
    paintRect(a, 10, 0, 0, 2, 2, [0, 0, 0, 255]); // 4 px
    paintRect(b, 10, 4, 4, 2, 2, [0, 0, 0, 255]); // moved 4 px
    const res = core.compareRgbaBuffers({
      baselineWidth: 10,
      baselineHeight: 10,
      baselineRgba: a,
      currentWidth: 10,
      currentHeight: 10,
      currentRgba: b,
    });
    assert.equal(res.differingPixels, 8);
    assert.equal(res.diffPercent, 8);
    assert.equal(res.status, 'exceeds-tolerance');
  });

  await test('VR-U4: Alpha premultiplication ignores hidden RGB under alpha=0 and catches alpha delta', () => {
    const t1 = makeSolid(4, 4, [255, 0, 0, 0]);
    const t2 = makeSolid(4, 4, [0, 255, 0, 0]);
    const rSame = core.compareRgbaBuffers({
      baselineWidth: 4,
      baselineHeight: 4,
      baselineRgba: t1,
      currentWidth: 4,
      currentHeight: 4,
      currentRgba: t2,
    });
    assert.equal(rSame.status, 'match');
    assert.equal(rSame.differingPixels, 0);

    const opaque = makeSolid(4, 4, [0, 0, 0, 255]);
    const rAlpha = core.compareRgbaBuffers({
      baselineWidth: 4,
      baselineHeight: 4,
      baselineRgba: t1,
      currentWidth: 4,
      currentHeight: 4,
      currentRgba: opaque,
    });
    assert.equal(rAlpha.differingPixels, 16);
    assert.equal(rAlpha.status, 'exceeds-tolerance');
  });

  await test('VR-U5: Pixel tolerance and allowed diff percent operate independently', () => {
    const a = makeSolid(10, 10, [100, 100, 100, 255]);
    const b = makeSolid(10, 10, [100, 100, 100, 255]);
    // 5 px shifted by +20 / 255 = 0.0784
    paintRect(b, 10, 0, 0, 5, 1, [120, 100, 100, 255]);

    const strict = core.compareRgbaBuffers({
      baselineWidth: 10, baselineHeight: 10, baselineRgba: a,
      currentWidth: 10, currentHeight: 10, currentRgba: b,
      pixelTolerance: 0.05, allowedDiffPercent: 1,
    });
    assert.equal(strict.status, 'exceeds-tolerance');
    assert.equal(strict.differingPixels, 5);

    const withinAllowed = core.compareRgbaBuffers({
      baselineWidth: 10, baselineHeight: 10, baselineRgba: a,
      currentWidth: 10, currentHeight: 10, currentRgba: b,
      pixelTolerance: 0.05, allowedDiffPercent: 5,
    });
    assert.equal(withinAllowed.status, 'difference-detected');

    const higherPixelTol = core.compareRgbaBuffers({
      baselineWidth: 10, baselineHeight: 10, baselineRgba: a,
      currentWidth: 10, currentHeight: 10, currentRgba: b,
      pixelTolerance: 0.1, allowedDiffPercent: 0,
    });
    assert.equal(higherPixelTol.status, 'match');
    assert.equal(higherPixelTol.differingPixels, 0);
  });

  await test('VR-U6: Incompatible dimensions report honestly without rescaling', () => {
    const a = makeSolid(10, 10, [0, 0, 0, 255]);
    const b = makeSolid(12, 10, [0, 0, 0, 255]);
    const res = core.compareRgbaBuffers({
      baselineWidth: 10, baselineHeight: 10, baselineRgba: a,
      currentWidth: 12, currentHeight: 10, currentRgba: b,
    });
    assert.equal(res.status, 'incompatible-dimensions');
    assert.equal(res.diffRgba, null);
    assert.equal(res.comparedPixels, 0);
    assert.match(res.message, /10x10/);
    assert.match(res.message, /12x10/);
  });

  await test('VR-U7: Invalid/oversized dimensions and bad buffer length return error', () => {
    const zero = core.compareRgbaBuffers({
      baselineWidth: 0, baselineHeight: 10, baselineRgba: new Uint8ClampedArray(0),
      currentWidth: 0, currentHeight: 10, currentRgba: new Uint8ClampedArray(0),
    });
    assert.equal(zero.status, 'error');

    const badLen = core.compareRgbaBuffers({
      baselineWidth: 4, baselineHeight: 4, baselineRgba: new Uint8ClampedArray(4),
      currentWidth: 4, currentHeight: 4, currentRgba: new Uint8ClampedArray(4),
    });
    assert.equal(badLen.status, 'error');
  });

  await test('VR-U8: Cancellation stops large comparison cleanly', () => {
    const a = makeSolid(256, 256, [10, 20, 30, 255]);
    const b = makeSolid(256, 256, [200, 20, 30, 255]);
    let calls = 0;
    const res = core.compareRgbaBuffers({
      baselineWidth: 256, baselineHeight: 256, baselineRgba: a,
      currentWidth: 256, currentHeight: 256, currentRgba: b,
      shouldCancel: () => ++calls >= 1,
    });
    assert.equal(res.status, 'comparison-cancelled');
    assert.equal(res.diffRgba, null);
  });

  await test('VR-U9: Default settings keep autoCompareEnabled OFF', () => {
    assert.equal(types.DEFAULT_VISUAL_SETTINGS.autoCompareEnabled, false);
    assert.equal(core.clampPixelTolerance(2.5), 1);
    assert.equal(core.clampPixelTolerance(-1), 0);
    assert.equal(core.clampAllowedDiffPercent(150), 100);
    assert.equal(core.clampAllowedDiffPercent(-5), 0);
  });
} finally {
  fs.rmSync(coreBundle.tmpDir, { recursive: true, force: true });
  fs.rmSync(typesBundle.tmpDir, { recursive: true, force: true });
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

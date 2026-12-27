/**
 * Phase 12-FOLLOWUP Unit/Contract Tests: Capture Identity, Fail-Closed Privacy & Lifecycle.
 *
 * Scope disclaimer:
 * - These tests use synthetic MediaStream/track stubs solely to verify fail-closed
 *   security boundaries, identity rejection, capability gating, and stream cleanup.
 * - They are NOT evidence of real interactive getDisplayMedia user capture (VR-03/VR-18).
 *
 * Run with: node scripts/phase12-followup-capture-tests.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-p12f-cap-'));
const outfile = path.join(tmpDir, 'bundle.mjs');
await esbuild.build({
  entryPoints: [path.resolve('src/services/visualRegression/visualCaptureService.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  external: ['node:*'],
});
const cap = await import(pathToFileURL(outfile).href);

function makeFakeTrack({
  displaySurface = 'browser',
  captureHandle = null,
  restrictImpl = async () => {},
  cropImpl = async () => {},
} = {}) {
  const listeners = new Map();
  let stopped = false;
  const track = {
    readyState: 'live',
    get stopped() { return stopped; },
    stop() {
      stopped = true;
      track.readyState = 'ended';
    },
    getSettings: () => (displaySurface === null ? {} : { displaySurface }),
    getCaptureHandle: () => captureHandle,
    restrictTo: restrictImpl,
    cropTo: cropImpl,
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
    },
    removeEventListener(name, fn) {
      listeners.get(name)?.delete(fn);
    },
    emit(name) {
      for (const fn of Array.from(listeners.get(name) ?? [])) fn();
    },
    setCaptureHandleForTest(h) {
      captureHandle = h;
    },
  };
  return track;
}

function makeFakeStream(track) {
  return {
    getVideoTracks: () => (track ? [track] : []),
    getTracks: () => (track ? [track] : []),
  };
}

function makePreviewEl({ connected = true, width = 400, height = 300 } = {}) {
  return {
    isConnected: connected,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height, right: width, bottom: height }),
  };
}

let savedHandleConfig = null;
function installEnv({
  secureContext = true,
  hasDisplayMedia = true,
  hasCropTarget = true,
  hasRestrictionTarget = true,
  hasCropTo = true,
  hasRestrictTo = true,
  hasCaptureHandle = true,
  getDisplayMediaImpl = async () => makeFakeStream(makeFakeTrack()),
} = {}) {
  savedHandleConfig = null;
  globalThis.window = {
    isSecureContext: secureContext,
    location: { origin: 'http://127.0.0.1:4175' },
    devicePixelRatio: 1,
    setTimeout,
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: hasDisplayMedia
        ? {
            getDisplayMedia: getDisplayMediaImpl,
            ...(hasCaptureHandle
              ? {
                  setCaptureHandleConfig(cfg) {
                    savedHandleConfig = cfg;
                  },
                }
              : {}),
          }
        : undefined,
    },
  });
  globalThis.CropTarget = hasCropTarget ? { fromElement: async () => ({ __crop: true }) } : undefined;
  globalThis.RestrictionTarget = hasRestrictionTarget
    ? { fromElement: async () => ({ __restrict: true }) }
    : undefined;
  globalThis.BrowserCaptureMediaStreamTrack = {
    prototype: {
      ...(hasCropTo ? { cropTo: async () => {} } : {}),
      ...(hasRestrictTo ? { restrictTo: async () => {} } : {}),
    },
  };
  globalThis.MediaStreamTrack = {
    prototype: {
      ...(hasCaptureHandle ? { getCaptureHandle: () => null } : {}),
    },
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

console.log('\nPhase 12-FOLLOWUP: Capture Identity, Privacy & Lifecycle Contract Tests\n');

try {
  await test('CAP-C1: Non-secure context disables live capture completely', () => {
    installEnv({ secureContext: false });
    const c = cap.detectVisualCaptureCapabilities();
    assert.equal(c.secureContext, false);
    assert.equal(c.displayMediaAvailable, false);
    assert.equal(c.safeLiveCaptureAvailable, false);
  });

  await test('CAP-C2: getDisplayMedia WITHOUT CropTarget/RestrictionTarget disables safe live capture', () => {
    installEnv({ hasCropTarget: false, hasRestrictionTarget: false });
    const c = cap.detectVisualCaptureCapabilities();
    assert.equal(c.displayMediaAvailable, true);
    assert.equal(c.safeLiveCaptureAvailable, false);
    assert.match(c.platformNote, /disabled/i);
  });

  await test('CAP-C3: CropTarget without BrowserCaptureMediaStreamTrack.prototype.cropTo is NOT reported available', () => {
    installEnv({ hasCropTarget: true, hasCropTo: false, hasRestrictionTarget: false, hasRestrictTo: false });
    const c = cap.detectVisualCaptureCapabilities();
    assert.equal(c.regionCaptureAvailable, false);
    assert.equal(c.safeLiveCaptureAvailable, false);
  });

  await test('CAP-C4: Full Chromium capabilities report Element + Region Capture + Capture Handle', () => {
    installEnv();
    const c = cap.detectVisualCaptureCapabilities();
    assert.equal(c.elementCaptureAvailable, true);
    assert.equal(c.regionCaptureAvailable, true);
    assert.equal(c.captureHandleAvailable, true);
    assert.equal(c.safeLiveCaptureAvailable, true);
    assert.equal(c.iframeDirectReadAvailable, false);
  });

  await test('CAP-C5: Rejects monitor and window displaySurface and stops tracks immediately', async () => {
    for (const surface of ['monitor', 'window']) {
      const track = makeFakeTrack({ displaySurface: surface });
      installEnv({ getDisplayMediaImpl: async () => makeFakeStream(track) });
      const res = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'capture-denied');
      assert.equal(track.stopped, true, `Track must stop for displaySurface=${surface}`);
    }
  });

  await test('CAP-C6: Foreign tab (both restrictTo and cropTo reject) FAILS CLOSED with zero fallback', async () => {
    const track = makeFakeTrack({
      displaySurface: 'browser',
      restrictImpl: async () => { throw new Error('InvalidStateError: foreign tab'); },
      cropImpl: async () => { throw new Error('InvalidStateError: foreign tab'); },
    });
    installEnv({ getDisplayMediaImpl: async () => makeFakeStream(track) });
    const res = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'capture-denied');
    assert.match(res.error, /could not prove preview-only ownership/i);
    assert.equal(track.stopped, true, 'Track must stop immediately on failed ownership proof');
  });

  await test('CAP-C7: Mismatched Capture Handle (another GB Coder tab or foreign origin) is rejected', async () => {
    const trackOtherTab = makeFakeTrack({
      displaySurface: 'browser',
      captureHandle: { handle: 'gbcoder-vr-OTHER-TAB', origin: 'http://127.0.0.1:4175' },
    });
    installEnv({ getDisplayMediaImpl: async () => makeFakeStream(trackOtherTab) });
    const r1 = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 'capture-denied');
    assert.equal(trackOtherTab.stopped, true);

    const trackOtherOrigin = makeFakeTrack({
      displaySurface: 'browser',
      captureHandle: { handle: savedHandleConfig?.handle, origin: 'https://evil.example' },
    });
    installEnv({ getDisplayMediaImpl: async () => makeFakeStream(trackOtherOrigin) });
    const r2 = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 'capture-denied');
    assert.equal(trackOtherOrigin.stopped, true);
  });

  await test('CAP-C8: capturehandlechange away from this tab stops active session immediately', async () => {
    const track = makeFakeTrack({ displaySurface: 'browser' });
    let endedReason = null;
    installEnv({ getDisplayMediaImpl: async () => makeFakeStream(track) });
    const res = await cap.startAuthorizedCaptureSession({
      previewElement: makePreviewEl(),
      onEnded: (r) => { endedReason = r; },
    });
    assert.equal(res.ok, true);
    assert.equal(res.session.source, 'display-media-element');
    assert.equal(res.session.isActive(), true);

    track.setCaptureHandleForTest({ handle: 'switched-tab', origin: 'https://other.example' });
    track.emit('capturehandlechange');
    assert.equal(res.session.isActive(), false);
    assert.equal(track.stopped, true);
    assert.ok(endedReason && /does not match/i.test(endedReason));
  });

  await test('CAP-C9: Missing displaySurface with failed crop fails closed', async () => {
    const track = makeFakeTrack({
      displaySurface: null,
      restrictImpl: async () => { throw new Error('unsupported'); },
      cropImpl: async () => { throw new Error('unsupported'); },
    });
    installEnv({ getDisplayMediaImpl: async () => makeFakeStream(track) });
    const res = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
    assert.equal(res.ok, false);
    assert.equal(res.status, 'capture-denied');
    assert.equal(track.stopped, true);
  });

  await test('CAP-C10: Detached or tiny preview element rejected BEFORE calling getDisplayMedia', async () => {
    let called = false;
    installEnv({
      getDisplayMediaImpl: async () => {
        called = true;
        return makeFakeStream(makeFakeTrack());
      },
    });
    const r1 = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl({ connected: false }) });
    assert.equal(r1.ok, false);
    assert.equal(called, false);

    const r2 = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl({ width: 4, height: 4 }) });
    assert.equal(r2.ok, false);
    assert.equal(called, false);
  });

  await test('CAP-C11: Permission denial and picker cancellation return capture-denied cleanly', async () => {
    for (const errName of ['NotAllowedError', 'AbortError']) {
      installEnv({
        getDisplayMediaImpl: async () => {
          const e = new Error(errName);
          e.name = errName;
          throw e;
        },
      });
      const res = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'capture-denied');
    }
  });

  await test('CAP-C12: 3 consecutive start/stop lifecycle iterations stop all tracks cleanly', async () => {
    const tracks = [];
    for (let i = 0; i < 3; i++) {
      const track = makeFakeTrack({
        displaySurface: 'browser',
        restrictImpl: i === 1 ? async () => { throw new Error('fallback to region'); } : async () => {},
      });
      tracks.push(track);
      installEnv({ getDisplayMediaImpl: async () => makeFakeStream(track) });
      const res = await cap.startAuthorizedCaptureSession({ previewElement: makePreviewEl() });
      assert.equal(res.ok, true);
      assert.equal(res.session.source, i === 1 ? 'display-media-region' : 'display-media-element');
      assert.equal(res.session.isActive(), true);
      res.session.stop();
      assert.equal(res.session.isActive(), false);
      assert.equal(track.stopped, true);
    }
    assert.ok(tracks.every((t) => t.stopped));
  });
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

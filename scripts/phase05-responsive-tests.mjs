/**
 * Phase 05 focused regression tests:
 * Multi-device responsive preview viewport math, presets, validation, orientation,
 * zoom scaling preserving logical CSS viewport width, hard panel cap, preference
 * persistence/sanitization/reset, reloadMultiple concurrency lock, secure
 * token-scoped scroll-sync message validation, and feedback-loop prevention.
 *
 * Run with: node scripts/phase05-responsive-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
  };
}

globalThis.localStorage = makeStorage();

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase05-'));

await build({
  stdin: {
    contents: `
      export * from './src/services/preview/responsivePreviewStore.ts';
      export * from './src/services/preview/previewReloadService.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);
const {
  RESPONSIVE_PRESETS,
  RESPONSIVE_SYNC_CHANNEL,
  RESPONSIVE_PREVIEW_SETTINGS_KEY,
  HARD_MAX_PANELS,
  createPanelFromPreset,
  validateViewportDimensions,
  togglePanelOrientation,
  resetPanelToPreset,
  computeZoomScale,
  computeScaledWrapperSize,
  sanitizeResponsiveSettings,
  loadResponsiveSettings,
  saveResponsiveSettings,
  resetResponsiveSettings,
  parsePreviewSyncMessage,
  createSyncLoopGuard,
  injectStaticScrollSync,
  previewReloadService,
} = mod;

test.after(() => {
  rmSync(outdir, { recursive: true, force: true });
});

test('A. Presets, custom dimension validation, orientation swap, and zoom math', () => {
  assert.ok(RESPONSIVE_PRESETS.some((p) => p.id === 'mobile' && p.width === 390 && p.height === 844));
  assert.ok(RESPONSIVE_PRESETS.some((p) => p.id === 'tablet' && p.width === 768 && p.height === 1024));
  assert.ok(RESPONSIVE_PRESETS.some((p) => p.id === 'desktop' && p.width === 1440 && p.height === 900));

  // Valid custom dimensions
  assert.deepEqual(validateViewportDimensions(480, 900), { valid: true, width: 480, height: 900 });
  // Reject invalid values: zero, negative, NaN, Infinity, oversized, tiny
  assert.equal(validateViewportDimensions(0, 800).valid, false);
  assert.equal(validateViewportDimensions(-390, 844).valid, false);
  assert.equal(validateViewportDimensions(NaN, 800).valid, false);
  assert.equal(validateViewportDimensions(Infinity, 800).valid, false);
  assert.equal(validateViewportDimensions(100, 800).valid, false);
  assert.equal(validateViewportDimensions(9999, 800).valid, false);
  assert.equal(validateViewportDimensions('abc', 800).valid, false);

  // Orientation toggle swaps width and height precisely
  const mobile = createPanelFromPreset('mobile', 'p-m1');
  const landscape = togglePanelOrientation(mobile);
  assert.equal(landscape.width, 844);
  assert.equal(landscape.height, 390);
  assert.equal(landscape.orientation, 'landscape');
  const reset = resetPanelToPreset(landscape);
  assert.equal(reset.width, 390);
  assert.equal(reset.height, 844);
  assert.equal(reset.orientation, 'portrait');

  // Zoom math preserves logical viewport while scaling wrapper visually
  const scaleFit = computeZoomScale('fit', 720, 900, 1440, 900);
  assert.equal(scaleFit, 0.5);
  assert.deepEqual(computeScaledWrapperSize(1440, 900, scaleFit), { width: 720, height: 450 });
  assert.equal(computeZoomScale('50', 1000, 1000, 390, 844), 0.5);
  assert.deepEqual(computeScaledWrapperSize(390, 844, 0.5), { width: 195, height: 422 });
  assert.equal(computeZoomScale('100', 300, 300, 1440, 900), 1);
});

test('B. Preference persistence, hard panel cap, corrupted storage recovery, and reset', () => {
  localStorage.clear();
  const def = loadResponsiveSettings();
  assert.equal(def.defaultMode, 'single');
  assert.equal(def.panels.length, 2); // Mobile + Desktop default
  assert.equal(def.scrollSyncEnabled, false);
  assert.equal(def.showDeviceFrame, false);
  assert.equal(def.maxPanels, HARD_MAX_PANELS);

  // Try to exceed hard panel limit with 10 panels & invalid dimensions
  const sanitized = sanitizeResponsiveSettings({
    maxPanels: 99,
    panels: [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `p-${i}`,
        presetId: 'mobile',
        label: `M${i}`,
        width: i === 0 ? -1 : 390,
        height: 844,
        orientation: 'portrait',
        zoom: 'fit',
      })),
    ],
  });
  assert.equal(sanitized.maxPanels, HARD_MAX_PANELS);
  assert.equal(sanitized.panels.length, HARD_MAX_PANELS);
  assert.ok(sanitized.panels.every((p) => p.width === 390));

  // Save + reload
  saveResponsiveSettings({
    defaultMode: 'multi',
    layout: 'stacked',
    showDeviceFrame: true,
    scrollSyncEnabled: true,
    defaultZoom: '75',
  });
  const loaded = loadResponsiveSettings();
  assert.equal(loaded.defaultMode, 'multi');
  assert.equal(loaded.layout, 'stacked');
  assert.equal(loaded.showDeviceFrame, true);
  assert.equal(loaded.scrollSyncEnabled, true);
  assert.equal(loaded.defaultZoom, '75');

  // Corrupted JSON falls back cleanly without crashing
  localStorage.setItem(RESPONSIVE_PREVIEW_SETTINGS_KEY, '{bad-json');
  const recovered = loadResponsiveSettings();
  assert.equal(recovered.defaultMode, 'single');
  assert.equal(recovered.panels.length, 2);

  // Reset restores defaults
  const reset = resetResponsiveSettings();
  assert.equal(reset.defaultMode, 'single');
  assert.equal(reset.scrollSyncEnabled, false);
});

test('C. Security validation for scroll-sync postMessage bridge & loop guard', () => {
  const winA = { id: 'winA' };
  const winB = { id: 'winB' };
  const rogue = { id: 'rogue' };
  const expectedSources = new Map([
    ['panel-a', winA],
    ['panel-b', winB],
  ]);
  const ctx = {
    expectedSources,
    expectedOrigin: 'null',
    expectedProjectId: 'proj-1',
    expectedSessionToken: 'tok-xyz',
  };

  const validMsg = {
    channel: RESPONSIVE_SYNC_CHANNEL,
    type: 'scroll',
    projectId: 'proj-1',
    sessionToken: 'tok-xyz',
    panelId: 'panel-a',
    ratioX: 0.25,
    ratioY: 0.75,
    ts: Date.now(),
  };

  // Valid message accepted
  assert.ok(parsePreviewSyncMessage({ source: winA, origin: 'null', data: validMsg }, ctx));
  // Wrong window source rejected (even with origin 'null' and matching token!)
  assert.equal(parsePreviewSyncMessage({ source: rogue, origin: 'null', data: validMsg }, ctx), null);
  assert.equal(parsePreviewSyncMessage({ source: winB, origin: 'null', data: validMsg }, ctx), null);
  // Wrong origin rejected
  assert.equal(parsePreviewSyncMessage({ source: winA, origin: 'https://evil.example', data: validMsg }, ctx), null);
  // Wrong projectId rejected (cross-project isolation)
  assert.equal(
    parsePreviewSyncMessage({ source: winA, origin: 'null', data: { ...validMsg, projectId: 'proj-2' } }, ctx),
    null,
  );
  // Wrong sessionToken rejected (stale frame)
  assert.equal(
    parsePreviewSyncMessage({ source: winA, origin: 'null', data: { ...validMsg, sessionToken: 'stale' } }, ctx),
    null,
  );
  // Unsupported / privileged message types rejected
  for (const badType of ['click', 'keydown', 'submit', 'eval', 'storage']) {
    assert.equal(
      parsePreviewSyncMessage({ source: winA, origin: 'null', data: { ...validMsg, type: badType } }, ctx),
      null,
    );
  }
  // Out-of-bounds ratios rejected
  assert.equal(
    parsePreviewSyncMessage({ source: winA, origin: 'null', data: { ...validMsg, ratioY: 1.5 } }, ctx),
    null,
  );
  assert.equal(
    parsePreviewSyncMessage({ source: winA, origin: 'null', data: { ...validMsg, ratioX: -0.1 } }, ctx),
    null,
  );

  // Feedback-loop guard blocks bounce-back from panel-b within cooldown, allows panel-a or after expiry
  const guard = createSyncLoopGuard(120);
  assert.equal(guard.shouldAccept('panel-a', 1000), true);
  assert.equal(guard.shouldAccept('panel-b', 1050), false);
  assert.equal(guard.shouldAccept('panel-a', 1060), true);
  assert.equal(guard.shouldAccept('panel-b', 1200), true);
  guard.reset();
  assert.equal(guard.shouldAccept('panel-b', 1210), true);

  // Script injection inserts safely without touching existing HTML structure
  const out = injectStaticScrollSync('<html><body><h1>Hi</h1></body></html>', 'proj-1', 'tok-xyz', 'panel-a');
  assert.ok(out.includes(RESPONSIVE_SYNC_CHANNEL));
  assert.ok(out.endsWith('</body></html>'));
});

test('D. previewReloadService.reloadMultiple guards concurrency & avoids restarting servers', async () => {
  previewReloadService.resetStats();

  function makeFakeIframe(url) {
    const listeners = new Map();
    return {
      src: url,
      contentWindow: null,
      addEventListener: (ev, cb) => listeners.set(ev, cb),
      removeEventListener: (ev) => listeners.delete(ev),
    };
  }

  const f1 = makeFakeIframe('http://localhost:5173/');
  const f2 = makeFakeIframe('http://localhost:5173/');

  const [resA, resB] = await Promise.all([
    previewReloadService.reloadMultiple([f1, f2], { serverUrl: 'http://localhost:5173/', timeoutMs: 20 }),
    previewReloadService.reloadMultiple([f1, f2], { serverUrl: 'http://localhost:5173/', timeoutMs: 20 }),
  ]);

  assert.equal(resA.length, 2);
  assert.ok(resA.every((r) => r.success && r.method === 'navigation'));
  assert.ok(resB.every((r) => !r.success && r.method === 'skipped'));

  const stats = previewReloadService.getStats();
  assert.equal(stats.serverRestartCount, 0);
  assert.equal(stats.npmInstallCount, 0);
  assert.equal(stats.skippedConcurrent, 2);
});

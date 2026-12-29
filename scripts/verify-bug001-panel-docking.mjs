/**
 * GB CODER: BUG-001 — Panel Docking, Duplicate Assist & Live Preview Recovery Tests
 *
 * Permanent focused regression suite validating:
 * - Single authoritative GB Assist docking ownership (never left + right simultaneously)
 * - Move GB Assist right: restores previous non-assist left view (defaults to Explorer), opens right sidebar, activates assist
 * - Move GB Assist left: removes from right, restores Live Preview on right, activates assist on left
 * - Show Live Preview recovery from any valid or broken state
 * - Show GB Assist respects authoritative dock location (left or right)
 * - Close GB Assist on right reveals Preview instead of leaving dead empty panel
 * - Hydration normalization repairs legacy/broken persisted layouts idempotently
 * - Invalid/collapsed/NaN dimensions and unknown panel IDs repaired safely
 * - Reset Panel Layout restores Explorer left, Preview right, Assist docked left, preserves editorLayout & settings
 */

import assert from 'node:assert/strict';
import {
  WORKBENCH_STORAGE_KEY,
  createDefaultWorkbenchLayout,
  loadWorkbenchLayout,
  saveWorkbenchLayout,
  normalizeWorkbenchLayout,
  getAssistDockLocation,
  moveAssistToContainer,
  showLivePreview,
  showCodeAssist,
  closeCodeAssist,
  removeAssistFromRight,
  resetPanelLayout,
  WORKBENCH_PRESETS,
} from '../src/services/workbench/workbenchLayoutStore.ts';

const mockStorage = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => mockStorage.get(key) ?? null,
    setItem: (key, val) => mockStorage.set(key, String(val)),
    removeItem: (key) => mockStorage.delete(key),
    clear: () => mockStorage.clear(),
  },
};

let passed = 0;
let total = 0;

function test(name, fn) {
  total++;
  try {
    fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    throw err;
  }
}

console.log('\n============================================================');
console.log('  GB CODER: BUG-001 PANEL DOCKING REGRESSION SUITE');
console.log('============================================================\n');

test('1. Move GB Assist right removes it from left, restores Explorer, opens right panel', () => {
  const initial = createDefaultWorkbenchLayout();
  assert.equal(initial.primarySidebar.activeViewId, 'code-assist');
  assert.equal(getAssistDockLocation(initial), 'left');

  const moved = moveAssistToContainer(
    { ...initial, secondarySidebar: { ...initial.secondarySidebar, visible: false } },
    'secondary_sidebar'
  );
  assert.equal(getAssistDockLocation(moved), 'right');
  assert.equal(moved.viewLocations['code-assist'], 'secondary_sidebar');
  assert.equal(moved.primarySidebar.activeViewId, 'explorer');
  assert.equal(moved.secondarySidebar.visible, true);
  assert.equal(moved.secondarySidebar.activeViewId, 'code-assist');
  assert.notEqual(moved.primarySidebar.activeViewId, moved.secondarySidebar.activeViewId);
});

test('2. Move GB Assist right preserves currently active non-assistant left view (e.g. Search)', () => {
  const initial = createDefaultWorkbenchLayout();
  const withSearch = {
    ...initial,
    primarySidebar: { ...initial.primarySidebar, activeViewId: 'search' },
  };
  const moved = moveAssistToContainer(withSearch, 'secondary_sidebar');
  assert.equal(moved.primarySidebar.activeViewId, 'search');
  assert.equal(moved.secondarySidebar.activeViewId, 'code-assist');
  assert.equal(moved.viewLocations['code-assist'], 'secondary_sidebar');
});

test('3. Move GB Assist right with fallback left view restores fallback when left was code-assist', () => {
  const initial = createDefaultWorkbenchLayout();
  const moved = moveAssistToContainer(initial, 'secondary_sidebar', 'source-control');
  assert.equal(moved.primarySidebar.activeViewId, 'source-control');
  assert.equal(moved.secondarySidebar.activeViewId, 'code-assist');
});

test('4. Move GB Assist back left restores Preview on right and prevents duplicates', () => {
  const rightDocked = moveAssistToContainer(createDefaultWorkbenchLayout(), 'secondary_sidebar');
  const backLeft = moveAssistToContainer(rightDocked, 'primary_sidebar');

  assert.equal(getAssistDockLocation(backLeft), 'left');
  assert.equal(backLeft.viewLocations['code-assist'], 'primary_sidebar');
  assert.equal(backLeft.primarySidebar.visible, true);
  assert.equal(backLeft.primarySidebar.activeViewId, 'code-assist');
  assert.equal(backLeft.secondarySidebar.activeViewId, 'preview');
});

test('5. Switch Preview -> GB Assist -> Preview repeatedly while docked right', () => {
  let state = moveAssistToContainer(createDefaultWorkbenchLayout(), 'secondary_sidebar');
  for (let i = 0; i < 5; i++) {
    state = showLivePreview(state);
    assert.equal(state.secondarySidebar.visible, true);
    assert.equal(state.secondarySidebar.activeViewId, 'preview');
    assert.equal(state.viewLocations['code-assist'], 'secondary_sidebar');

    state = showCodeAssist(state);
    assert.equal(state.secondarySidebar.visible, true);
    assert.equal(state.secondarySidebar.activeViewId, 'code-assist');
    assert.notEqual(state.primarySidebar.activeViewId, 'code-assist');
  }
});

test('6. Closing/removing right-docked GB Assist restores seamless Preview-only right panel without changing left view', () => {
  const rightDocked = moveAssistToContainer(
    { ...createDefaultWorkbenchLayout(), primarySidebar: { ...createDefaultWorkbenchLayout().primarySidebar, activeViewId: 'search' } },
    'secondary_sidebar'
  );
  const afterClose = closeCodeAssist(rightDocked, 'secondary_sidebar');
  assert.equal(afterClose.secondarySidebar.visible, true);
  assert.equal(afterClose.secondarySidebar.activeViewId, 'preview');
  assert.equal(getAssistDockLocation(afterClose), 'left');
  assert.equal(afterClose.primarySidebar.activeViewId, 'search');

  const afterRemove = removeAssistFromRight(rightDocked);
  assert.equal(afterRemove.secondarySidebar.visible, true);
  assert.equal(afterRemove.secondarySidebar.activeViewId, 'preview');
  assert.equal(getAssistDockLocation(afterRemove), 'left');
  assert.equal(afterRemove.primarySidebar.activeViewId, 'search');
});

test('7. Closing left-docked GB Assist restores previous left view (defaults to Explorer)', () => {
  const initial = createDefaultWorkbenchLayout();
  const afterClose = closeCodeAssist(initial, 'primary_sidebar');
  assert.equal(afterClose.primarySidebar.activeViewId, 'explorer');

  const afterCloseWithFallback = closeCodeAssist(initial, 'primary_sidebar', 'search');
  assert.equal(afterCloseWithFallback.primarySidebar.activeViewId, 'search');
});

test('8. showCodeAssist respects authoritative dock location (left vs right)', () => {
  const leftDocked = {
    ...createDefaultWorkbenchLayout(),
    primarySidebar: { ...createDefaultWorkbenchLayout().primarySidebar, visible: false, activeViewId: 'explorer' },
  };
  const openedLeft = showCodeAssist(leftDocked);
  assert.equal(openedLeft.primarySidebar.visible, true);
  assert.equal(openedLeft.primarySidebar.activeViewId, 'code-assist');
  assert.notEqual(openedLeft.secondarySidebar.activeViewId, 'code-assist');

  const rightDocked = {
    ...moveAssistToContainer(createDefaultWorkbenchLayout(), 'secondary_sidebar'),
    secondarySidebar: {
      ...createDefaultWorkbenchLayout().secondarySidebar,
      visible: false,
      activeViewId: 'preview',
    },
  };
  const openedRight = showCodeAssist(rightDocked);
  assert.equal(openedRight.secondarySidebar.visible, true);
  assert.equal(openedRight.secondarySidebar.activeViewId, 'code-assist');
  assert.notEqual(openedRight.primarySidebar.activeViewId, 'code-assist');
});

test('9. Hydration repairs legacy contradictory saved state (assistant active on BOTH sides)', () => {
  mockStorage.clear();
  const broken = {
    ...createDefaultWorkbenchLayout(),
    viewLocations: {
      ...createDefaultWorkbenchLayout().viewLocations,
      'code-assist': 'secondary_sidebar',
    },
    primarySidebar: { visible: true, width: 280, activeViewId: 'code-assist' },
    secondarySidebar: { visible: true, width: 360, activeViewId: 'code-assist' },
  };
  mockStorage.set(WORKBENCH_STORAGE_KEY, JSON.stringify(broken));

  const hydrated = loadWorkbenchLayout();
  assert.equal(hydrated.viewLocations['code-assist'], 'secondary_sidebar');
  assert.equal(hydrated.primarySidebar.activeViewId, 'explorer');
  assert.equal(hydrated.secondarySidebar.activeViewId, 'code-assist');

  // Idempotent
  assert.deepEqual(normalizeWorkbenchLayout(hydrated), hydrated);
});

test('10. Hydration repairs hidden right panel with stale active assistant and invalid dimensions/IDs', () => {
  mockStorage.clear();
  const broken = {
    ...createDefaultWorkbenchLayout(),
    viewLocations: {
      ...createDefaultWorkbenchLayout().viewLocations,
      'code-assist': 'secondary_sidebar',
      unknownPanel: 'primary_sidebar',
    },
    primarySidebar: { visible: true, width: 10, activeViewId: 'does-not-exist' },
    secondarySidebar: { visible: false, width: Number.NaN, activeViewId: 'code-assist' },
    bottomPanel: { visible: true, height: 5, activeViewId: 'explorer', isMaximized: false },
  };
  mockStorage.set(WORKBENCH_STORAGE_KEY, JSON.stringify(broken));

  const hydrated = loadWorkbenchLayout();
  assert.equal(hydrated.primarySidebar.width, 280);
  assert.equal(hydrated.primarySidebar.activeViewId, 'explorer');
  assert.equal(hydrated.secondarySidebar.width, 360);
  assert.equal(hydrated.secondarySidebar.visible, false);
  assert.equal(hydrated.secondarySidebar.activeViewId, 'preview');
  assert.equal(hydrated.bottomPanel.height, 240);
  assert.equal(hydrated.bottomPanel.activeViewId, 'terminal');
  assert.equal('unknownPanel' in hydrated.viewLocations, false);
});

test('11. Hydration repairs assistant active on right while docked left', () => {
  mockStorage.clear();
  const broken = {
    ...createDefaultWorkbenchLayout(),
    viewLocations: {
      ...createDefaultWorkbenchLayout().viewLocations,
      'code-assist': 'primary_sidebar',
    },
    primarySidebar: { visible: true, width: 280, activeViewId: 'code-assist' },
    secondarySidebar: { visible: true, width: 360, activeViewId: 'code-assist' },
  };
  mockStorage.set(WORKBENCH_STORAGE_KEY, JSON.stringify(broken));

  const hydrated = loadWorkbenchLayout();
  assert.equal(hydrated.primarySidebar.activeViewId, 'code-assist');
  assert.equal(hydrated.secondarySidebar.activeViewId, 'preview');
});

test('12. Reset Panel Layout restores Explorer left, Preview right, Assist left, preserves editor & settings', () => {
  const dirty = moveAssistToContainer(createDefaultWorkbenchLayout(), 'secondary_sidebar');
  dirty.primarySidebar.visible = false;
  dirty.primarySidebar.width = 500;
  dirty.secondarySidebar.visible = false;
  dirty.secondarySidebar.width = 700;
  dirty.settings.fontSize = 18;
  dirty.editorLayout.groups[0].openPaths = ['src/App.tsx', 'src/main.tsx'];
  dirty.editorLayout.groups[0].activePath = 'src/App.tsx';

  const reset = resetPanelLayout(dirty);
  assert.equal(reset.primarySidebar.visible, true);
  assert.equal(reset.primarySidebar.width, 280);
  assert.equal(reset.primarySidebar.activeViewId, 'explorer');
  assert.equal(reset.secondarySidebar.visible, true);
  assert.equal(reset.secondarySidebar.width, 360);
  assert.equal(reset.secondarySidebar.activeViewId, 'preview');
  assert.equal(reset.viewLocations['code-assist'], 'primary_sidebar');
  assert.equal(reset.viewLocations['preview'], 'secondary_sidebar');
  assert.equal(reset.settings.fontSize, 18);
  assert.deepEqual(reset.editorLayout.groups[0].openPaths, ['src/App.tsx', 'src/main.tsx']);
  assert.equal(reset.editorLayout.groups[0].activePath, 'src/App.tsx');
});

test('13. DEFAULT, PREVIEW_FOCUSED, AI_WORKFLOW presets never leave duplicate GB Assist', () => {
  const rightDocked = moveAssistToContainer(createDefaultWorkbenchLayout(), 'secondary_sidebar');
  for (const preset of ['DEFAULT', 'PREVIEW_FOCUSED', 'AI_WORKFLOW']) {
    const applied = WORKBENCH_PRESETS[preset](rightDocked);
    assert.equal(
      applied.primarySidebar.activeViewId === 'code-assist' &&
        applied.secondarySidebar.activeViewId === 'code-assist',
      false,
      `Preset ${preset} must not duplicate code-assist`
    );
  }
});

test('14. Persistence round-trip preserves right-docked state and valid active tab', () => {
  mockStorage.clear();
  const state = moveAssistToContainer(createDefaultWorkbenchLayout(), 'secondary_sidebar');
  state.secondarySidebar.activeViewId = 'code-assist';
  saveWorkbenchLayout(state);

  const reloaded = loadWorkbenchLayout();
  assert.equal(reloaded.viewLocations['code-assist'], 'secondary_sidebar');
  assert.equal(reloaded.secondarySidebar.visible, true);
  assert.equal(reloaded.secondarySidebar.activeViewId, 'code-assist');
  assert.equal(reloaded.primarySidebar.activeViewId, 'explorer');
});

console.log('\n============================================================');
console.log(`  ALL ${passed} / ${total} BUG-001 REGRESSION TESTS PASSED`);
console.log('============================================================\n');

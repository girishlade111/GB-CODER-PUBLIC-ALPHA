/**
 * Phase 10 focused unit & security tests: Visual Source Editing (#154).
 *
 * Run with: node scripts/phase10-visual-edit-tests.mjs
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
  };
}
globalThis.localStorage = makeStorage();

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase10-'));

async function bundleAndImport(entryFile, outName) {
  const outfile = join(outdir, outName);
  await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + `?v=${Date.now()}-${Math.random()}`);
}

const veMod = await bundleAndImport('src/services/visualEdit/index.ts', 'visualEdit.mjs');

test.after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

// A. Source Mapping
test('A1: Instruments static HTML with ephemeral markers, exact offsets, and strips cleanly on export', () => {
  const html = `<!DOCTYPE html>
<html lang="en">
<head><title>Test</title></head>
<body>
  <button id="cta" class="btn primary" style="color: #fff;">Click</button>
  <p class="card">One</p>
  <p class="card">Two</p>
  <script>const x = "<div id='fake'></div>";</script>
</body>
</html>`;

  const res = veMod.instrumentHtmlForVisualEdit({
    projectId: 'proj-1',
    entryHtmlPath: 'index.html',
    html,
  });

  // Original HTML never mutated
  assert.ok(!html.includes('data-gb-ve-id'));
  // Instrumented preview HTML has ephemeral markers
  assert.ok(res.instrumentedHtml.includes('data-gb-ve-id="ve-0"'));
  // Script string contents are NOT tokenized as elements
  assert.ok(!res.instrumentedHtml.includes("<div id='fake' data-gb-ve-id"));
  // Stripping removes every temporary marker
  assert.equal(veMod.stripVisualEditMarkers(res.instrumentedHtml), html);

  const btnEntry = Object.values(res.sourceMap.markers).find((m) => m.idAttr === 'cta');
  assert.ok(btnEntry, 'Must map #cta button');
  assert.equal(btnEntry.tagName, 'button');
  assert.equal(btnEntry.inlineStyleValue, 'color: #fff;');
  assert.equal(btnEntry.line, 5);

  const files = [{ path: 'index.html', language: 'html', content: html }];
  assert.equal(
    veMod.resolveMarkerSource(res.sourceMap, btnEntry.markerId, files, 'proj-1').confidence,
    'verified',
  );
  // Missing marker (e.g. dynamic JS DOM node) -> ambiguous!
  assert.equal(
    veMod.resolveMarkerSource(res.sourceMap, null, files, 'proj-1').confidence,
    'ambiguous',
  );
  // Wrong project -> unsupported!
  assert.equal(
    veMod.resolveMarkerSource(res.sourceMap, btnEntry.markerId, files, 'proj-OTHER').confidence,
    'unsupported',
  );
  // Modified file -> stale!
  assert.equal(
    veMod.resolveMarkerSource(res.sourceMap, btnEntry.markerId, [{ path: 'index.html', language: 'html', content: html + '\n<!-- edit -->' }], 'proj-1').confidence,
    'stale',
  );
});

// B. Style transformation & surgical patches
test('B1: Inline style patch is surgical, validates CSS values, and preserves unrelated attributes', () => {
  const html = `<!DOCTYPE html><html><head></head><body>\n  <button id="cta" style="color: #fff; font-size: 14px;">Buy</button>\n</body></html>`;
  const { sourceMap } = veMod.instrumentHtmlForVisualEdit({ projectId: 'p1', entryHtmlPath: 'index.html', html });
  const entry = Object.values(sourceMap.markers).find((m) => m.idAttr === 'cta');

  const okPatch = veMod.buildInlineStylePatchProposal({
    projectId: 'p1',
    revision: sourceMap.revision,
    entry,
    currentContent: html,
    changes: [{ property: 'background-color', value: '#0078d4' }, { property: 'border-radius', value: '8px' }],
  });
  assert.equal(okPatch.ok, true);
  assert.ok(okPatch.proposal.proposedContent.includes('color: #fff; font-size: 14px; background-color: #0078d4; border-radius: 8px;'));
  assert.ok(!okPatch.proposal.proposedContent.includes('!important'));
  assert.equal(okPatch.proposal.isSharedScope, false);

  // Reject unsafe CSS values & unsupported properties
  assert.equal(veMod.validateCssValue('color', 'red; background: url(evil)').ok, false);
  assert.equal(veMod.validateCssValue('color', 'red !important').ok, false);
  assert.equal(veMod.validateCssValue('position', 'fixed').ok, false);
  assert.equal(veMod.validateCssValue('padding', '12px 16px').ok, true);
  assert.equal(veMod.validateCssValue('grid-template-columns', '1fr 1fr').ok, true);
});

test('B2: CSS rule matcher detects shared selectors, preserves unrelated rules, and handles @media', () => {
  const html = `<html><body><button class="btn">One</button><button class="btn">Two</button></body></html>`;
  const css = `/* header */\nbody { margin: 0; }\n.btn {\n  background-color: #222222;\n  padding: 8px;\n}\n@media (max-width: 600px) {\n  .btn { padding: 4px; }\n}\n`;
  const files = [
    { path: 'index.html', language: 'html', content: html },
    { path: 'style.css', language: 'css', content: css },
  ];

  const rules = veMod.findMatchedCssRulesForElement(files, files[0], {
    tagName: 'button',
    id: '',
    classes: ['btn'],
  });
  assert.equal(rules.length, 2);
  const baseRule = rules.find((r) => !r.mediaQuery);
  assert.equal(baseRule.isShared, true);
  assert.equal(baseRule.estimatedMatchCount, 2);
  assert.ok(rules.some((r) => r.mediaQuery === '(max-width: 600px)'));

  const patch = veMod.buildCssRulePatchProposal({
    projectId: 'p1',
    revision: 'rev-1',
    rule: baseRule,
    currentContent: css,
    changes: [{ property: 'background-color', value: '#10b981' }],
  });
  assert.equal(patch.ok, true);
  assert.ok(patch.proposal.isSharedScope);
  assert.match(patch.proposal.warning, /2 elements/);
  // Unrelated comments & rules preserved byte-for-byte
  assert.ok(patch.proposal.proposedContent.includes('/* header */\nbody { margin: 0; }'));
  assert.ok(patch.proposal.proposedContent.includes('background-color: #10b981;'));
  assert.ok(patch.proposal.proposedContent.includes('padding: 8px;'));
  assert.ok(patch.proposal.proposedContent.includes('.btn { padding: 4px; }'));

  // Stale content hash rejected
  const stalePatch = veMod.buildCssRulePatchProposal({
    projectId: 'p1',
    revision: 'rev-1',
    rule: baseRule,
    currentContent: css + '\n.extra { color: red; }',
    changes: [{ property: 'background-color', value: '#10b981' }],
  });
  assert.equal(stalePatch.ok, false);
});

// C. Preview security bridge validation
test('C1: validateVisualEditMessage rejects bad source, origin, project, session, revision, and oversized payload', () => {
  const expectedWin = { id: 'ok' };
  const badWin = { id: 'spoof' };
  const baseMsg = {
    channel: veMod.VISUAL_EDIT_CHANNEL,
    version: veMod.VISUAL_EDIT_VERSION,
    type: 'element-selected',
    projectId: 'proj-A',
    sessionId: 'sess-1',
    revision: 'rev-abc',
    element: {
      markerId: 've-2',
      tagName: 'button',
      id: 'cta',
      classes: ['btn'],
      inlineStyle: 'color: red;',
      ancestors: [{ tagName: 'body', id: '', classes: [], markerId: 've-0' }],
      computedStyles: { color: 'rgb(255, 0, 0)', 'evil-prop': 'bad' },
      logicalViewport: { width: 1280, height: 720 },
    },
  };
  const ctx = {
    expectedSource: expectedWin,
    expectedOrigin: 'null',
    expectedProjectId: 'proj-A',
    expectedSessionId: 'sess-1',
    expectedRevision: 'rev-abc',
  };

  const ok = veMod.validateVisualEditMessage({ source: expectedWin, origin: 'null', data: baseMsg }, ctx);
  assert.equal(ok.ok, true);
  assert.equal(ok.message.element.computedStyles.color, 'rgb(255, 0, 0)');
  assert.equal('evil-prop' in ok.message.element.computedStyles, false);

  assert.equal(veMod.validateVisualEditMessage({ source: badWin, origin: 'null', data: baseMsg }, ctx).ok, false);
  assert.equal(veMod.validateVisualEditMessage({ source: expectedWin, origin: 'https://evil.test', data: baseMsg }, ctx).ok, false);
  assert.equal(veMod.validateVisualEditMessage({ source: expectedWin, origin: 'null', data: { ...baseMsg, projectId: 'proj-B' } }, ctx).ok, false);
  assert.equal(veMod.validateVisualEditMessage({ source: expectedWin, origin: 'null', data: { ...baseMsg, sessionId: 'sess-OLD' } }, ctx).ok, false);
  assert.equal(veMod.validateVisualEditMessage({ source: expectedWin, origin: 'null', data: { ...baseMsg, revision: 'rev-OLD' } }, ctx).ok, false);
  assert.equal(veMod.validateVisualEditMessage({ source: expectedWin, origin: 'null', data: { ...baseMsg, type: 'write-file' } }, ctx).ok, false);
  assert.equal(
    veMod.validateVisualEditMessage(
      { source: expectedWin, origin: 'null', data: { ...baseMsg, element: { ...baseMsg.element, inlineStyle: 'x'.repeat(70000) } } },
      ctx,
    ).ok,
    false,
  );
});

// D. Settings validation
test('D1: Visual edit settings validate, persist, and reset safely', () => {
  localStorage.clear();
  const saved = veMod.saveVisualEditSettings({ highlightColor: '#10b981', readOnlyMode: true });
  assert.equal(saved.highlightColor, '#10b981');
  assert.equal(saved.readOnlyMode, true);
  const bad = veMod.sanitizeVisualEditSettings({ highlightColor: 'javascript:alert(1)' });
  assert.equal(bad.highlightColor, '#0078d4');
  const reset = veMod.resetVisualEditSettings();
  assert.equal(reset.highlightColor, '#0078d4');
  assert.equal(reset.readOnlyMode, false);
});

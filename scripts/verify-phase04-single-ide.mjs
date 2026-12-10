/**
 * Phase 04 Verification — GB Coder Single-IDE Conversion & Legacy Project Migration.
 *
 * Tests against real source modules via esbuild + fake-indexeddb (disposable fixtures only).
 * Run with: node --test scripts/verify-phase04-single-ide.mjs
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';

await import('fake-indexeddb/auto');

function installBrowserShims() {
  const storage = new Map();
  const localStorage = {
    get length() { return storage.size; },
    key(i) { return Array.from(storage.keys())[i] ?? null; },
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(String(k), String(v)); },
    removeItem(k) { storage.delete(String(k)); },
    clear() { storage.clear(); },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: localStorage, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: {
      location: { pathname: '/app/projects', search: '', hash: '', origin: 'http://localhost:5173' },
      history: { pushState() {}, replaceState() {} },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
      localStorage,
      indexedDB: globalThis.indexedDB,
      crypto: globalThis.crypto,
    },
    configurable: true,
  });
}

installBrowserShims();

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase04-'));
await build({
  stdin: {
    contents: `
      export * from './src/services/projects/projectDatabase.ts';
      export * from './src/services/projects/legacyProjectMigration.ts';
      export * from './src/services/webcontainer/staticServerAdapter.ts';
      export * from './src/services/enhancedTemplateService.ts';
      export * from './src/services/snapshotService.ts';
      export * from './src/utils/appRoutes.ts';
      export * from './src/types/files.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'silent',
});

const mods = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);

after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {}
});

test('1. Legacy plain-project detection, transactional migration, metadata/binary/snapshot preservation & rollback', async () => {
  localStorage.clear();

  // Seed legacy snapshot + autosave to verify both survive migration
  const seedSnap = {
    id: 'snap-1',
    name: 'Pre-migration Snapshot',
    timestamp: 1700000000000,
    dateString: '2023-11-14',
    projectState: {
      project: {
        projectType: 'plain',
        files: [
          { path: 'index.html', language: 'html', content: '<div class="box">Legacy</div>' },
          { path: 'style.css', language: 'css', content: '.box { color: red; }' },
          { path: 'script.js', language: 'javascript', content: 'console.log("hi");' },
        ],
      },
      openPaths: ['index.html'],
      activePath: 'index.html',
      externalLibraries: [],
      settings: { autoSaveEnabled: true, theme: 'dark', editorFontSize: 14 },
    },
    isAutoSave: false,
  };
  localStorage.setItem('gbcoder_snapshots', JSON.stringify([seedSnap]));
  localStorage.setItem('gbcoder_autosave', JSON.stringify({ ...seedSnap, lastModified: '2023-11-14T00:00:00Z' }));

  const legacyRecord = await mods.createProject({
    name: 'Legacy Landing Site',
    editorStyle: 'plain',
    projectType: 'plain',
    files: [
      { path: 'index.html', language: 'html', content: '<main class="hero">Hello</main>' },
      { path: 'style.css', language: 'css', content: '.hero { color: #222; }' },
      { path: 'script.js', language: 'javascript', content: 'window.__ran = true;' },
      { path: 'about.html', language: 'html', content: '<!DOCTYPE html><html><body><h1>About</h1></body></html>' },
      { path: 'assets/pixel.png', language: 'plaintext', content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', encoding: 'base64' },
    ],
  });
  assert.ok(legacyRecord, 'Legacy fixture should be created in IDB');

  const vscodeRecord = await mods.createProject({
    name: 'Existing Fullstack',
    editorStyle: 'vscode',
    projectType: 'react',
    entry: 'main.jsx',
    files: [
      { path: 'package.json', language: 'json', content: '{"name":"app","scripts":{"dev":"vite"}}' },
      { path: 'main.jsx', language: 'javascript', content: 'console.log(1);' },
    ],
  });
  assert.ok(vscodeRecord);

  const detected = mods.detectLegacyPlainProjects([legacyRecord, vscodeRecord]);
  assert.equal(detected.length, 1);
  assert.equal(detected[0].id, legacyRecord.id);

  // Migrate legacy project
  const migrated = await mods.migrateLegacyProjectToVSCode(legacyRecord.id);
  assert.equal(migrated.ok, true);
  assert.equal(migrated.status, 'migrated');
  assert.equal(migrated.converted, true);
  assert.equal(migrated.record.editorStyle, 'vscode');
  assert.equal(migrated.record.name, 'Legacy Landing Site');
  assert.equal(migrated.record.createdAt, legacyRecord.createdAt);

  const htmlFile = migrated.files.find((f) => f.path === 'index.html');
  assert.ok(htmlFile);
  assert.match(htmlFile.content, /<!DOCTYPE html>/i);
  assert.match(htmlFile.content, /\.\/style\.css/);
  assert.match(htmlFile.content, /\.\/script\.js/);

  const binaryAsset = migrated.files.find((f) => f.path === 'assets/pixel.png');
  assert.equal(binaryAsset?.encoding, 'base64');
  assert.match(binaryAsset?.content ?? '', /^iVBORw0K/);

  const multiPage = migrated.files.find((f) => f.path === 'about.html');
  assert.ok(multiPage?.content.includes('<h1>About</h1>'));

  // Idempotent on second run
  const second = await mods.migrateLegacyProjectToVSCode(legacyRecord.id);
  assert.equal(second.ok, true);
  assert.equal(second.status, 'already_vscode');

  // Verify snapshots + autosave untouched
  assert.equal(JSON.parse(localStorage.getItem('gbcoder_snapshots')).length, 1);
  assert.ok(localStorage.getItem('gbcoder_autosave'));

  // Verify existing VS Code project remained completely unaffected
  const untouched = await mods.getProject(vscodeRecord.id);
  assert.equal(untouched?.editorStyle, 'vscode');
  const untouchedFiles = await mods.readProjectFiles(vscodeRecord.id);
  assert.equal(untouchedFiles.length, 2);

  // Verify rollback restores original plain record & fragment
  const rolled = await mods.rollbackLegacyProjectMigration(legacyRecord.id);
  assert.equal(rolled.ok, true);
  assert.equal(rolled.record?.editorStyle, 'plain');
  const rolledFiles = await mods.readProjectFiles(legacyRecord.id);
  assert.equal(rolledFiles.find((f) => f.path === 'index.html')?.content, '<main class="hero">Hello</main>');
  assert.equal(rolledFiles.find((f) => f.path === 'assets/pixel.png')?.encoding, 'base64');
});

test('2. React & Vue conversion, incompatible refusal, ZIP + Portable JSON compatibility', async () => {
  const legacyReact = await mods.createProject({
    name: 'Legacy React App',
    editorStyle: 'plain',
    projectType: 'react',
    entry: 'main.jsx',
    files: [
      { path: 'index.html', language: 'html', content: '<div id="root"></div>' },
      { path: 'main.jsx', language: 'javascript', content: 'export const x = 1;' },
    ],
  });
  const migratedReact = await mods.migrateLegacyProjectToVSCode(legacyReact.id);
  assert.equal(migratedReact.ok, true);
  assert.equal(migratedReact.record.editorStyle, 'vscode');
  assert.equal(migratedReact.record.projectType, 'react');
  assert.equal(migratedReact.record.entry, 'main.jsx');

  const legacyVue = await mods.createProject({
    name: 'Legacy Vue App',
    editorStyle: 'plain',
    projectType: 'vue',
    entry: 'main.js',
    files: [
      { path: 'index.html', language: 'html', content: '<div id="app"></div>' },
      { path: 'App.vue', language: 'html', content: '<template><p>Vue</p></template>' },
      { path: 'main.js', language: 'javascript', content: 'console.log("vue");' },
    ],
  });
  const migratedVue = await mods.migrateLegacyProjectToVSCode(legacyVue.id);
  assert.equal(migratedVue.ok, true);
  assert.equal(migratedVue.record.editorStyle, 'vscode');
  assert.equal(migratedVue.record.projectType, 'vue');

  // Incompatible project (path traversal) refuses without mutating stored record
  const badRecord = await mods.createProject({
    name: 'Unsafe Legacy',
    editorStyle: 'plain',
    projectType: 'plain',
    files: [
      { path: '../outside.js', language: 'javascript', content: 'bad()' },
    ],
  });
  const badRes = await mods.migrateLegacyProjectToVSCode(badRecord.id);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.status, 'incompatible');
  const stillPlain = await mods.getProject(badRecord.id);
  assert.equal(stillPlain?.editorStyle, 'plain');

  // ZIP export preserves binary assets + extra files without double-wrapping
  const zipFiles = [
    { path: 'index.html', language: 'html', content: '<h1>Export Test</h1>' },
    { path: 'style.css', language: 'css', content: 'h1 { color: teal; }' },
    { path: 'script.js', language: 'javascript', content: 'console.log(42);' },
    { path: 'about.html', language: 'html', content: '<!DOCTYPE html><html><body>About</body></html>' },
    { path: 'logo.png', language: 'plaintext', content: 'iVBORw0KGgo=', encoding: 'base64' },
  ];
  const zipBlob = await mods.exportLegacyProjectZipBlob(badRecord, zipFiles);
  const zip = await JSZip.loadAsync(await zipBlob.arrayBuffer());
  assert.ok(zip.file('index.html'), 'ZIP must contain index.html');
  assert.ok(zip.file('style.css'), 'ZIP must contain style.css');
  assert.ok(zip.file('script.js'), 'ZIP must contain script.js');
  assert.ok(zip.file('about.html'), 'ZIP must preserve extra page about.html');
  assert.ok(zip.file('logo.png'), 'ZIP must preserve binary logo.png');

  // Portable JSON backup matches Static Editor backup schema
  const portable = mods.buildPortableStaticEditorBackup(badRecord, zipFiles);
  assert.equal(portable.version, 1);
  assert.equal(portable.source, 'gb-coder-legacy-migration');
  assert.equal(portable.projectMetadata.id, badRecord.id);
  assert.ok(Array.isArray(portable.currentSession.project.files));
  assert.equal(portable.currentSession.project.files.length, 5);
  assert.ok(Array.isArray(portable.snapshots));
});

test('3. Ready-made website templates preserved (54 total: plain=43, react=8, vue=3) & convertible', async () => {
  const templates = mods.enhancedTemplateService.getAllTemplatesMetadata();
  const counts = templates.reduce(
    (acc, t) => {
      acc[t.projectType] = (acc[t.projectType] || 0) + 1;
      return acc;
    },
    {},
  );
  assert.equal(templates.length, 54);
  assert.equal(counts.plain, 43);
  assert.equal(counts.react, 8);
  assert.equal(counts.vue, 3);

  const samplePlainMeta = templates.find((t) => t.projectType === 'plain');
  assert.ok(samplePlainMeta);
  const payload = await mods.enhancedTemplateService.getTemplateById(samplePlainMeta.id);
  assert.ok(payload);
  const triple = 'files' in payload
    ? payload.files.map((f) => ({ path: f.path, content: f.content, language: mods.languageForPath(f.path) }))
    : mods.createPlainProject(payload.html || '', payload.css || '', payload.javascript || '').files;

  const converted = mods.convertLegacyPlainFilesToWorkspace(triple, {
    projectName: samplePlainMeta.name,
    projectType: 'plain',
  });
  const html = converted.files.find((f) => f.path === 'index.html');
  assert.ok(html?.content.includes('<!DOCTYPE html>'));
  assert.ok(html?.content.includes('./style.css'));
});

test('4. Static website adapter runs projects without package.json & handles multi-page fallback', () => {
  const staticFiles = [
    { path: 'index.html', language: 'html', content: '<!DOCTYPE html><html><head><link rel="stylesheet" href="./style.css"></head><body><h1>Static Home</h1><script src="./app.js"></script></body></html>' },
    { path: 'style.css', language: 'css', content: 'h1 { color: purple; }' },
    { path: 'app.js', language: 'javascript', content: 'console.log("ok</script>");' },
  ];
  assert.equal(mods.isStaticPreviewable(staticFiles), true);
  assert.equal(mods.isStaticPreviewable([{ path: 'README.md', language: 'markdown', content: '# Hi' }]), false);

  const cmd = mods.getStaticServerCommand(4173);
  assert.match(cmd, /^node -e /);
  assert.ok(cmd.includes("Buffer.from('"));
  assert.ok(Buffer.from(cmd.split("'")[1], 'base64').toString('utf8').includes('4173'));

  const doc = mods.buildStaticFallbackSrcDoc(staticFiles);
  assert.ok(doc);
  assert.match(doc, /<style[^>]*>[\s\S]*color: purple;[\s\S]*<\/style>/);
  assert.match(doc, /console\.log\("ok<\\\/script>"\)/);
  assert.match(doc, /__gbcoder_storage_probe__/);
});

test('5. Route parsing supports safe legacy redirects', () => {
  assert.deepEqual(mods.parseAppRoute('/app/editor'), { kind: 'legacy-editor' });
  assert.deepEqual(mods.parseAppRoute('/app/projects/abc_123/editor'), { kind: 'editor', projectId: 'abc_123' });
  assert.deepEqual(mods.parseAppRoute('/app/projects/abc_123/ide'), { kind: 'ide', projectId: 'abc_123' });
  assert.equal(mods.projectIdeUrl('abc_123'), '/app/projects/abc_123/ide');
});

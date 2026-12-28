/**
 * EXTRA-03F Permanent Regression & Performance Suite:
 * Deep verification of all six Project Tools features:
 *   #113 Paste Image as Asset
 *   #108 Project Dependency Graph (+ 100-file & 1,000-file benchmarks)
 *   #102 Local Folder Editing (mock handle contract verification)
 *   #100 Patch Studio
 *   #88  Workspace Secret Scanner (+ 500-file benchmark)
 *   #95  Project Walkthrough (+ malformed IDB & deletion cleanup)
 *
 * Run with: node scripts/extra03f-project-tools-tests.mjs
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-e03f-'));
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

const bundles = await Promise.all([
  loadMod('src/services/projectTools/assetPaste.ts'),
  loadMod('src/services/projectTools/dependencyGraph.ts'),
  loadMod('src/services/projectTools/localFolderService.ts'),
  loadMod('src/services/projectTools/patchStudio.ts'),
  loadMod('src/services/projectTools/secretScanner.ts'),
  loadMod('src/services/projectTools/projectToolsStore.ts'),
  loadMod('src/services/shareExportService.ts'),
]);

const [assetB, graphB, folderB, patchB, secretB, storeB, shareB] = bundles;
const asset = assetB.mod;
const graph = graphB.mod;
const folder = folderB.mod;
const patch = patchB.mod;
const secret = secretB.mod;
const store = storeB.mod;
const share = shareB.mod;

let passed = 0;
let failed = 0;
const metrics = {};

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

console.log('\nEXTRA-03F Project Tools Regression & Performance Suite\n');

try {
  /* ---------------- #113 Paste Image as Asset ---------------- */
  await test('113-magic: validates real magic bytes and rejects spoofed/corrupt payloads', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]);
    const gifBytes = new TextEncoder().encode('GIF89a...');
    const webpBytes = new TextEncoder().encode('RIFF\x10\x00\x00\x00WEBP');
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const fakeBytes = new TextEncoder().encode('NOT AN IMAGE');

    assert.equal(asset.validateImageMagicBytes(pngBytes, 'image/png').ok, true);
    assert.equal(asset.validateImageMagicBytes(jpgBytes, 'image/jpeg').ok, true);
    assert.equal(asset.validateImageMagicBytes(gifBytes, 'image/gif').ok, true);
    assert.equal(asset.validateImageMagicBytes(webpBytes, 'image/webp').ok, true);
    assert.equal(asset.validateImageMagicBytes(svgBytes, 'image/svg+xml').ok, true);

    assert.equal(asset.validateImageMagicBytes(fakeBytes, 'image/png').ok, false);
    assert.equal(asset.validateImageMagicBytes(fakeBytes, 'image/jpeg').ok, false);
    assert.equal(asset.validateImageMagicBytes(fakeBytes, 'image/webp').ok, false);
    assert.equal(asset.validateImageMagicBytes(fakeBytes, 'image/gif').ok, false);
    assert.equal(asset.validateImageMagicBytes(fakeBytes, 'image/svg+xml').ok, false);
    assert.equal(asset.validateImageMagicBytes(new Uint8Array(), 'image/png').ok, false);
  });

  await test('113-names: handles case-insensitive collisions, Unicode transliteration, nested paths, JS snippets, byte size', () => {
    const col = asset.resolveUniqueAssetPath('assets/img', 'Hero.png', ['assets/img/hero.PNG']);
    assert.equal(col.path, 'assets/img/Hero-2.png');
    assert.equal(col.deduplicated, true);

    const uni = asset.sanitizeAssetFilename('café-logo.png', 'image/png');
    assert.equal(uni.ok, true);
    assert.equal(uni.filename, 'cafe-logo.png');
    assert.equal(uni.transliterated, true);

    const cjk = asset.sanitizeAssetFilename('画像.png', 'image/png');
    assert.equal(cjk.ok, true);
    assert.equal(cjk.filename, 'pasted-image.png');
    assert.equal(cjk.transliterated, true);

    assert.equal(asset.buildRelativeAssetPath('pages/sub/about.html', 'assets/img/hero.png'), '../../assets/img/hero.png');
    assert.equal(
      asset.formatAssetReference('src/main.js', '../assets/hero.png').snippet,
      "new URL('../assets/hero.png', import.meta.url).href",
    );
    assert.equal(
      asset.formatAssetReference('index.html', 'assets/hero.png', 'Banner', 'markdown').snippet,
      '![Banner](assets/hero.png)',
    );

    const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    assert.equal(asset.dataUrlToByteLength(png1x1), 70);
    assert.equal(asset.formatByteSize(1536), '1.5 KB');
  });

  /* ---------------- #108 Project Dependency Graph ---------------- */
  await test('108-syntax: ignores comments/strings, resolves re-exports/require/static dynamic/CSS/JSON, classifies aliases', () => {
    const files = [
      {
        path: 'src/entry.ts',
        language: 'typescript',
        content: [
          '// import ghost from "./comment-fake.ts";',
          '/* export * from "./block-comment.ts"; */',
          'const str = "import x from \'./string-fake.ts\'";',
          'const tpl = `import y from "./tpl-fake.ts"`;',
          'import def, { a } from "./a";',
          'export { b } from "./reexport";',
          'export * as ns from "./dir";',
          'const cjs = require("./legacy.cjs");',
          'import data from "./config.json";',
          'import "./styles.css";',
          'import("./lazy");',
          'const dynName = "./x"; import(dynName);',
          'import aliasMod from "@/utils/helper";',
          'import extPkg from "zod";',
        ].join('\n'),
      },
      { path: 'src/a.ts', language: 'typescript', content: 'export const a = 1;' },
      { path: 'src/reexport.ts', language: 'typescript', content: 'export const b = 2;' },
      { path: 'src/dir/index.ts', language: 'typescript', content: 'export const d = 3;' },
      { path: 'src/legacy.cjs', language: 'javascript', content: 'module.exports = {};' },
      { path: 'src/config.json', language: 'json', content: '{}' },
      { path: 'src/lazy.ts', language: 'typescript', content: 'export const z = 9;' },
      {
        path: 'src/styles.css',
        language: 'css',
        content: '/* @import "./fake.css"; */\n@import url("./base.css");',
      },
      { path: 'src/base.css', language: 'css', content: 'body {}' },
      { path: 'src/self.js', language: 'javascript', content: 'import "./self.js";' },
      { path: 'src/orphan.js', language: 'javascript', content: 'export const unused = true;' },
      { path: 'a/util.js', language: 'javascript', content: 'export const u = "a";' },
      { path: 'b/util.js', language: 'javascript', content: 'export const u = "b";' },
    ];
    const g = graph.buildProjectDependencyGraph(files);

    assert.equal(g.summary.missingCount, 0, `Expected 0 missing (no comment/string fakes), got ${g.summary.missingCount}`);
    assert.equal(g.summary.aliasCount, 1, 'Expected @/utils/helper classified as alias');
    assert.equal(g.summary.externalCount, 1, 'Expected zod classified as external');
    assert.equal(g.summary.dynamicImportCount, 1, 'Expected only non-literal import(dynName) flagged');
    assert.ok(g.edges.some((e) => e.kind === 'js-dynamic-import' && e.to === 'src/lazy.ts'));
    assert.ok(g.edges.some((e) => e.kind === 'js-reexport' && e.to === 'src/reexport.ts'));
    assert.ok(g.edges.some((e) => e.kind === 'js-reexport' && e.to === 'src/dir/index.ts'));
    assert.ok(g.edges.some((e) => e.kind === 'js-require' && e.to === 'src/legacy.cjs'));
    assert.ok(g.edges.filter((e) => e.from === 'src/styles.css').length === 1, 'CSS @import url() must not double-count');
    assert.ok(g.cycles.some((c) => c[0] === 'src/self.js' && c[1] === 'src/self.js'), 'Self cycle expected');
    assert.ok(g.potentiallyUnusedFiles.includes('src/orphan.js'));
    assert.ok(g.nodes.some((n) => n.id === 'a/util.js') && g.nodes.some((n) => n.id === 'b/util.js'));

    const json = JSON.parse(graph.exportDependencyGraphJson(g));
    assert.equal(json.format, 'gb-coder-dependency-graph-v1');
    const dot = graph.exportDependencyGraphDot(g);
    assert.ok(dot.startsWith('digraph Dependencies {'));
  });

  await test('108-perf: benchmarks 100-file and 1,000-file synthetic dependency graphs', () => {
    const makeProject = (n) =>
      Array.from({ length: n }, (_, i) => ({
        path: `src/mod${Math.floor(i / 25)}/file${i}.ts`,
        language: 'typescript',
        content: `import { v } from "../mod${Math.floor(((i + 1) % n) / 25)}/file${(i + 1) % n}.ts";\nexport const f${i} = v + ${i};`,
      }));

    const g100 = graph.buildProjectDependencyGraph(makeProject(100));
    assert.equal(g100.summary.fileCount, 100);
    assert.equal(g100.truncated, false);
    metrics.depGraph100Ms = g100.durationMs;

    const g1000 = graph.buildProjectDependencyGraph(makeProject(1000));
    assert.equal(g1000.summary.fileCount, 1000);
    assert.equal(g1000.truncated, false);
    metrics.depGraph1000Ms = g1000.durationMs;
    assert.ok(g1000.durationMs < 5000, `1000-file graph too slow: ${g1000.durationMs}ms`);
  });

  /* ---------------- #102 Local Folder Editing ---------------- */
  await test('102-hardening: path guards, read-only mode, create/rename, deletion detection, partial write abort, exclusions', async () => {
    assert.equal(folder.isSafeRelativeFolderPath('C:/windows/win.ini'), false);
    assert.equal(folder.isSafeRelativeFolderPath('a\0b.js'), false);
    assert.equal(folder.isSafeRelativeFolderPath('foo/bar.'), false);
    assert.equal(folder.isSafeRelativeFolderPath('foo/bar '), false);
    assert.equal(folder.isSafeRelativeFolderPath('src/app.ts'), true);

    const disk = new Map([['app.js', 'v1']]);
    const deletedSet = new Set();
    let rwPerm = 'granted';
    let abortCalled = false;
    let failWriteOnce = false;

    const makeFileHandle = (name) => ({
      kind: 'file',
      name,
      getFile: async () => {
        if (deletedSet.has(name)) {
          const e = new Error('not found');
          e.name = 'NotFoundError';
          throw e;
        }
        const txt = disk.get(name) ?? '';
        return { lastModified: Date.now(), size: txt.length, text: async () => txt };
      },
      createWritable: async () => ({
        write: async (data) => {
          if (failWriteOnce) {
            failWriteOnce = false;
            throw new Error('disk full');
          }
          disk.set(name, data);
        },
        close: async () => {},
        abort: async () => { abortCalled = true; },
      }),
      queryPermission: async ({ mode }) => (mode === 'read' ? 'granted' : rwPerm),
    });

    const dirHandle = {
      kind: 'directory',
      name: 'disposable',
      values: async function* () {
        for (const k of disk.keys()) {
          if (!deletedSet.has(k)) yield makeFileHandle(k);
        }
        yield {
          kind: 'directory',
          name: 'custom_skip',
          values: async function* () { yield makeFileHandle('ignored.js'); },
        };
      },
      getFileHandle: async (name, opts) => {
        if (!disk.has(name) && opts?.create) disk.set(name, '');
        return makeFileHandle(name);
      },
      removeEntry: async (name) => {
        disk.delete(name);
      },
      queryPermission: async ({ mode }) => (mode === 'read' ? 'granted' : rwPerm),
    };

    const bound = await folder.bindLocalDirectoryHandle('lf-p1', dirHandle, { extraSkipDirs: ['custom_skip'] });
    assert.equal(bound.importedFiles.length, 1);
    assert.equal(bound.importedFiles[0].path, 'app.js');

    // Read-only mode blocks writes distinctly
    rwPerm = 'denied';
    const roRes = await folder.writeFileToLocalFolder({ projectId: 'lf-p1', path: 'app.js', content: 'ro-edit' });
    assert.equal(roRes.ok, false);
    assert.equal(roRes.readOnly, true);
    assert.equal(disk.get('app.js'), 'v1');

    // Restore write permission; partial write failure triggers abort()
    rwPerm = 'granted';
    failWriteOnce = true;
    const failRes = await folder.writeFileToLocalFolder({ projectId: 'lf-p1', path: 'app.js', content: 'boom' });
    assert.equal(failRes.ok, false);
    assert.equal(abortCalled, true);

    // Create & rename
    const cr = await folder.createFileInLocalFolder({ projectId: 'lf-p1', path: 'note.txt', content: 'hello' });
    assert.equal(cr.ok, true);
    const rn = await folder.renameFileInLocalFolder({ projectId: 'lf-p1', oldPath: 'note.txt', newPath: 'renamed.txt' });
    assert.equal(rn.ok, true);
    assert.equal(disk.has('note.txt'), false);
    assert.equal(disk.get('renamed.txt'), 'hello');

    // External deletion detected cleanly
    deletedSet.add('app.js');
    const changes = await folder.detectExternalChanges('lf-p1');
    assert.equal(changes.find((c) => c.path === 'app.js')?.status, 'deleted-externally');

    folder.disconnectLocalFolder('lf-p1');
  });

  /* ---------------- #100 Patch Studio ---------------- */
  await test('100-edge: CRLF, no trailing newline, Unicode, overlap conflict, delete, rename, export selected', () => {
    // CRLF preservation
    const crlfDiff = '--- a/win.txt\n+++ b/win.txt\n@@ -1,2 +1,2 @@\n a\n-b\n+B\n';
    const p1 = patch.parseUnifiedDiff(crlfDiff);
    const r1 = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'win.txt', content: 'a\r\nb\r\n' }],
      parsedFiles: p1.files,
      selectedHunkIds: new Set(p1.files[0].hunks.map((h) => h.id)),
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.updatedFiles['win.txt'], 'a\r\nB\r\n');

    // Missing trailing newline preserved
    const noNlDiff = '--- a/n.txt\n+++ b/n.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n\\ No newline at end of file\n';
    const p2 = patch.parseUnifiedDiff(noNlDiff);
    const r2 = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'n.txt', content: 'old' }],
      parsedFiles: p2.files,
      selectedHunkIds: new Set(p2.files[0].hunks.map((h) => h.id)),
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.updatedFiles['n.txt'], 'new');

    // Unicode
    const uniDiff = '--- a/u.txt\n+++ b/u.txt\n@@ -1,1 +1,1 @@\n-café\n+日本語\n';
    const p3 = patch.parseUnifiedDiff(uniDiff);
    const r3 = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'u.txt', content: 'café' }],
      parsedFiles: p3.files,
      selectedHunkIds: new Set(p3.files[0].hunks.map((h) => h.id)),
    });
    assert.equal(r3.ok, true);
    assert.equal(r3.updatedFiles['u.txt'], '日本語');

    // Overlapping selected hunks MUST conflict
    const overlapDiff = [
      '--- a/o.txt',
      '+++ b/o.txt',
      '@@ -1,2 +1,2 @@',
      '-line1',
      '+LINE1',
      ' line2',
      '@@ -1,2 +1,2 @@',
      ' line1',
      '-line2',
      '+LINE2',
    ].join('\n');
    const p4 = patch.parseUnifiedDiff(overlapDiff);
    const r4 = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'o.txt', content: 'line1\nline2' }],
      parsedFiles: p4.files,
      selectedHunkIds: new Set(p4.files[0].hunks.map((h) => h.id)),
    });
    assert.equal(r4.ok, false);
    assert.ok(r4.conflicts.some((c) => /overlaps/i.test(c.reason || '')));

    // File deletion
    const delDiff = '--- a/drop.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-bye\n';
    const p5 = patch.parseUnifiedDiff(delDiff);
    const r5 = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'drop.txt', content: 'bye' }],
      parsedFiles: p5.files,
      selectedHunkIds: new Set(p5.files[0].hunks.map((h) => h.id)),
    });
    assert.equal(r5.ok, true);
    assert.deepEqual(r5.deletedFiles, ['drop.txt']);

    // Rename-only git diff
    const renDiff = 'diff --git a/old.js b/new.js\nrename from old.js\nrename to new.js\n';
    const p6 = patch.parseUnifiedDiff(renDiff);
    assert.equal(p6.ok, true);
    const r6 = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'old.js', content: 'export const x = 1;' }],
      parsedFiles: p6.files,
      selectedHunkIds: new Set(),
      selectedFileIds: new Set([p6.files[0].id]),
    });
    assert.equal(r6.ok, true);
    assert.deepEqual(r6.renamedFiles, [{ from: 'old.js', to: 'new.js' }]);

    // Export selected diff
    const multi = patch.parseUnifiedDiff('--- a/f1.txt\n+++ b/f1.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n--- a/f2.txt\n+++ b/f2.txt\n@@ -1,1 +1,1 @@\n-c\n+d\n');
    const exported = patch.buildSelectedUnifiedDiff(multi.files, new Set([multi.files[1].hunks[0].id]));
    assert.ok(exported.includes('f2.txt') && !exported.includes('f1.txt'));
  });

  /* ---------------- #88 Workspace Secret Scanner ---------------- */
  await test('88-coverage: detects headers, DB URIs, tokens, .env, skips placeholders/binaries, strict masking, async cancel', async () => {
    const fakeDbPwd = 'SuperFakeDbPass12345';
    const fakeShortPwd = 'p@ss987654';
    const fakeEnvTok = 'EnvFakeToken_9876543210';
    const fakeAuth = 'Basic dXNlcjpwYXNzMTIzNDU=';
    const files = [
      { path: 'db.js', language: 'javascript', content: `const u = "postgres://admin:${fakeDbPwd}@db.local/app";` },
      { path: 'auth.js', language: 'javascript', content: `const h = { Authorization: "${fakeAuth}", password: "${fakeShortPwd}" };` },
      { path: '.env', language: 'ini', content: `API_SECRET_KEY=${fakeEnvTok}\nSAFE_KEY=changeme\n` },
      { path: 'docs.md', language: 'markdown', content: 'password = "example_password_here"\napi_key = process.env.MY_KEY' },
      { path: 'logo.png', language: 'javascript', encoding: 'base64', content: 'iVBORw0KGgo=' },
      { path: 'inline.png', language: 'javascript', content: 'data:image/png;base64,iVBORw0KGgo=' },
    ];
    const r = secret.scanWorkspaceForSecrets(files, [], 's-p1');
    assert.equal(r.skippedBinaryFiles, 2);
    assert.ok(r.findings.some((f) => f.ruleId === 'db-connection-uri'));
    assert.ok(r.findings.some((f) => f.ruleId === 'auth-header'));
    assert.ok(r.findings.some((f) => f.ruleId === 'env-credential'));
    assert.ok(!r.findings.some((f) => f.filePath === 'docs.md'), 'Docs placeholders should not trigger');

    const report = secret.buildMaskedSecretReport(r);
    assert.ok(!report.includes(fakeDbPwd));
    assert.ok(!report.includes(fakeShortPwd));
    assert.ok(!report.includes(fakeEnvTok));
    assert.ok(!report.includes(fakeAuth));
    assert.ok(report.includes('cannot guarantee the absence of secrets'));

    // shareExportService also catches DB URI
    assert.ok(share.detectPotentialSecrets(`postgres://admin:${fakeDbPwd}@db.local/app`).length > 0);

    // Tight short-secret masking
    assert.equal(secret.maskSecretValue('short1234', 'password-assignment'), '*********');

    // Async chunked scan + cancellation + 500-file benchmark
    const bigFiles = Array.from({ length: 500 }, (_, i) => ({
      path: `src/f${i}.js`,
      language: 'javascript',
      content: `export const val${i} = ${i};\n`,
    }));
    const t0 = performance.now();
    const bigRes = await secret.scanWorkspaceForSecretsAsync(bigFiles, [], 's-perf');
    metrics.secretScan500Ms = Math.round((performance.now() - t0) * 100) / 100;
    assert.equal(bigRes.scannedFiles, 500);
    assert.equal(bigRes.cancelled, false);

    const ctrl = new AbortController();
    ctrl.abort();
    const cancelled = await secret.scanWorkspaceForSecretsAsync(bigFiles, [], 's-cancel', { signal: ctrl.signal });
    assert.equal(cancelled.cancelled, true);
  });

  /* ---------------- #95 Project Walkthrough ---------------- */
  await test('95-extended: metadata, duplicate, completed tracking, import/export validation, delete cleanup, malformed hydrate', async () => {
    const wt = store.createWalkthrough('wt-e03f-1', 'Arch Tour', 'Overview');
    const s1 = store.addWalkthroughStep('wt-e03f-1', wt.id, { title: 'Intro', description: 'Main entry', filePath: 'index.html', startLine: 1, endLine: 2 });
    const dup = store.duplicateWalkthroughStep('wt-e03f-1', wt.id, s1.id);
    assert.ok(dup && dup.title.includes('(Copy)'));
    store.toggleWalkthroughStepCompleted('wt-e03f-1', wt.id, s1.id);
    store.updateWalkthroughMeta('wt-e03f-1', wt.id, { description: 'Updated' });

    const exp = store.exportWalkthroughJson(store.getProjectToolsState('wt-e03f-1').walkthroughs[0]);
    const badJson = store.importWalkthroughJson('wt-e03f-2', '{bad');
    assert.equal(badJson.ok, false);
    const badPath = store.importWalkthroughJson('wt-e03f-2', JSON.stringify({
      format: 'gb-coder-walkthrough-v1',
      name: 'Evil',
      steps: [{ title: 'X', filePath: '../secret.txt', startLine: 1, endLine: 1 }],
    }));
    assert.equal(badPath.ok, false);

    const okImp = store.importWalkthroughJson('wt-e03f-2', exp);
    assert.equal(okImp.ok, true);
    assert.equal(okImp.walkthrough.steps.length, 2);

    // Unsafe path validation
    const unsafeVal = store.validateWalkthroughSteps([{ id: 'u', title: 'Bad', description: '', filePath: '../etc/passwd', startLine: 1, endLine: 1 }], []);
    assert.equal(unsafeVal[0].status, 'invalid-path');

    // Immutable update: mutating a step must replace the walkthrough reference for React useMemo
    const beforeRef = store.getProjectToolsState('wt-e03f-1').walkthroughs[0];
    store.updateWalkthroughStep('wt-e03f-1', wt.id, s1.id, { filePath: 'renamed-entry.html' });
    const afterRef = store.getProjectToolsState('wt-e03f-1').walkthroughs[0];
    assert.notEqual(beforeRef, afterRef, 'updateWalkthroughStep must produce a new walkthrough reference');

    // Permanent deletion cleanup
    await store.hydrateProjectToolsState('wt-e03f-1');
    const deleted = await store.deleteProjectToolsState('wt-e03f-1');
    assert.equal(deleted, true);
    assert.equal((await store.hydrateProjectToolsState('wt-e03f-1')).walkthroughs.length, 0);
    assert.equal((await store.hydrateProjectToolsState('wt-e03f-2')).walkthroughs.length, 1);

    // Malformed persisted record does not crash hydrate
    await new Promise((resolve) => {
      const req = indexedDB.open('gb-coder-project-tools', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projectToolsStates', 'readwrite');
        tx.objectStore('projectToolsStates').put({ projectId: 'wt-corrupt', walkthroughs: 'nope', secretExclusions: [null, 42] });
        tx.oncomplete = () => resolve();
      };
    });
    const recovered = await store.hydrateProjectToolsState('wt-corrupt');
    assert.deepEqual(recovered.walkthroughs, []);
    assert.deepEqual(recovered.secretExclusions, []);
  });
} finally {
  await store.closeProjectToolsDb();
  for (const b of bundles) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nMetrics: ${JSON.stringify(metrics)}`);
console.log(`Results: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

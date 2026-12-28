/**
 * Fast-Track Batch 03 Unit Tests:
 * Covers #113 (asset validation, traversal rejection, dedup naming, relative paths,
 * snippet formatting), #108 (dep graph resolution, missing module, cycle detection,
 * reverse refs, depth filtering, dynamic import note), #102 (local folder safe path,
 * external change detection, no silent overwrite, permission revocation, guest clear),
 * #100 (unified diff parse, selective hunk apply, conflict detection against latest
 * buffer, traversal/binary rejection, undo snapshot), #88 (secret scanning, strict
 * masking, scoped exclusions, masked export contains zero raw secret), and #95
 * (walkthrough create/reorder/validate/repair + project/guest isolation).
 *
 * Run with: node scripts/batch03-project-tools-tests.mjs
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-b03-'));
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

const assetB = await loadMod('src/services/projectTools/assetPaste.ts');
const graphB = await loadMod('src/services/projectTools/dependencyGraph.ts');
const folderB = await loadMod('src/services/projectTools/localFolderService.ts');
const patchB = await loadMod('src/services/projectTools/patchStudio.ts');
const secretB = await loadMod('src/services/projectTools/secretScanner.ts');
const storeB = await loadMod('src/services/projectTools/projectToolsStore.ts');

const asset = assetB.mod;
const graph = graphB.mod;
const folder = folderB.mod;
const patch = patchB.mod;
const secret = secretB.mod;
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

console.log('\nFast-Track Batch 03: Project Tools Unit Tests\n');

try {
  await test('B03-113: Paste image validates type/size, blocks traversal, deduplicates names, formats relative refs', () => {
    assert.equal(asset.validateImageAssetInput({ mimeType: 'image/png', sizeBytes: 1024 }).ok, true);
    assert.equal(asset.validateImageAssetInput({ mimeType: 'application/x-msdownload', sizeBytes: 1024 }).ok, false);
    assert.equal(asset.validateImageAssetInput({ mimeType: 'image/png', sizeBytes: asset.MAX_PASTED_IMAGE_BYTES + 1 }).ok, false);
    assert.equal(asset.normalizeAssetFolder('../escape').ok, false);
    assert.equal(asset.sanitizeAssetFilename('../evil.png', 'image/png').ok, false);

    const first = asset.resolveUniqueAssetPath('assets', 'hero.png', []);
    assert.equal(first.path, 'assets/hero.png');
    assert.equal(first.deduplicated, false);

    const second = asset.resolveUniqueAssetPath('assets', 'hero.png', ['assets/hero.png']);
    assert.equal(second.path, 'assets/hero-2.png');
    assert.equal(second.deduplicated, true);

    assert.equal(asset.buildRelativeAssetPath('pages/about.html', 'assets/hero.png'), '../assets/hero.png');
    assert.equal(asset.formatAssetReference('index.html', 'assets/hero.png', 'Hero').snippet, '<img src="assets/hero.png" alt="Hero" />');
    assert.equal(asset.formatAssetReference('README.md', 'assets/hero.png', 'Hero').snippet, '![Hero](assets/hero.png)');
    assert.equal(asset.formatAssetReference('style.css', 'assets/hero.png').snippet, "url('assets/hero.png')");
    assert.equal(asset.formatAssetReference('data.json', 'assets/hero.png').mode, 'path-only');
  });

  await test('B03-108: Dependency graph resolves imports, detects cycles & missing modules, filters depth & reverse refs', () => {
    const files = [
      { path: 'index.html', language: 'html', content: '<script src="./src/a.js"></script><link rel="stylesheet" href="./style.css">' },
      { path: 'style.css', language: 'css', content: 'body { color: #000; }' },
      { path: 'src/a.js', language: 'javascript', content: 'import { b } from "./b.js";\nimport { missing } from "./nope.js";\nimport pkg from "lodash";\nimport("./lazy.js");\nconst p = "./dyn"; import(p);' },
      { path: 'src/b.js', language: 'javascript', content: 'import { a } from "./a.js";' },
    ];
    const g = graph.buildProjectDependencyGraph(files);
    assert.equal(g.summary.missingCount, 2);
    assert.equal(g.summary.externalCount, 1);
    assert.ok(g.summary.cycleCount >= 1, 'Expected cycle src/a.js <-> src/b.js');
    assert.equal(g.summary.dynamicImportCount, 1);

    const rev = graph.filterGraphByDepth(g, 'src/a.js', 1, 'in');
    assert.ok(rev.nodeIds.has('index.html'));
    assert.ok(rev.nodeIds.has('src/b.js'));
  });

  await test('B03-102: Local folder blocks traversal, detects external modification, refuses silent overwrite, handles revocation', async () => {
    let diskText = 'initial';
    let perm = 'granted';
    let writeCount = 0;
    const fileHandle = {
      kind: 'file',
      name: 'app.js',
      getFile: async () => ({ lastModified: 1, size: diskText.length, text: async () => diskText }),
      createWritable: async () => ({
        write: async (data) => { diskText = data; writeCount++; },
        close: async () => {},
      }),
      queryPermission: async () => perm,
    };
    const dirHandle = {
      kind: 'directory',
      name: 'test-dir',
      values: async function* () { yield fileHandle; },
    };

    assert.equal(folder.isSafeRelativeFolderPath('../secret.txt'), false);
    await folder.bindLocalDirectoryHandle('proj-f1', dirHandle);

    // Clean write succeeds
    const okWrite = await folder.writeFileToLocalFolder({ projectId: 'proj-f1', path: 'app.js', content: 'v2' });
    assert.equal(okWrite.ok, true);
    assert.equal(diskText, 'v2');

    // External modification blocks silent overwrite
    diskText = 'external-edit';
    const changes = await folder.detectExternalChanges('proj-f1');
    assert.equal(changes.length, 1);
    assert.equal(changes[0].status, 'modified-externally');
    const blocked = await folder.writeFileToLocalFolder({ projectId: 'proj-f1', path: 'app.js', content: 'stale-v3' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.conflict, true);
    assert.equal(diskText, 'external-edit');
    assert.equal(writeCount, 1);

    // Revoked permission blocks write
    perm = 'denied';
    const revoked = await folder.writeFileToLocalFolder({ projectId: 'proj-f1', path: 'app.js', content: 'v4', forceOverwrite: true });
    assert.equal(revoked.ok, false);
    assert.equal(revoked.revoked, true);

    folder.clearGuestLocalFolder('proj-f1');
    assert.equal(folder.getLocalFolderSession('proj-f1'), null);
  });

  await test('B03-100: Patch studio applies selected hunk only, detects conflict against latest buffer, rejects traversal/binary, supports undo', () => {
    const multiPatch = [
      '--- a/one.txt',
      '+++ b/one.txt',
      '@@ -1,2 +1,2 @@',
      ' line1',
      '-old2',
      '+new2',
      '--- a/two.txt',
      '+++ b/two.txt',
      '@@ -1,1 +1,1 @@',
      '-alpha',
      '+beta',
    ].join('\n');
    const parsed = patch.parseUnifiedDiff(multiPatch);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.files.length, 2);

    const onlyFirst = new Set([parsed.files[0].hunks[0].id]);
    const res = patch.evaluateAndApplyPatch({
      persistedFiles: [
        { path: 'one.txt', content: 'line1\nold2' },
        { path: 'two.txt', content: 'alpha' },
      ],
      parsedFiles: parsed.files,
      selectedHunkIds: onlyFirst,
    });
    assert.equal(res.ok, true);
    assert.equal(res.updatedFiles['one.txt'], 'line1\nnew2');
    assert.equal(Object.prototype.hasOwnProperty.call(res.updatedFiles, 'two.txt'), false);
    assert.equal(res.undoSnapshot['one.txt'], 'line1\nold2');

    // Conflict against unsaved latest editor buffer
    const conflict = patch.evaluateAndApplyPatch({
      persistedFiles: [{ path: 'one.txt', content: 'line1\nold2' }],
      latestBuffers: { 'one.txt': 'line1\nUNSAVED_CHANGE' },
      parsedFiles: parsed.files,
      selectedHunkIds: onlyFirst,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflicts.length, 1);

    // Reject traversal & binary patches
    const trav = patch.parseUnifiedDiff('--- a/../etc/passwd\n+++ b/../etc/passwd\n@@ -1,1 +1,1 @@\n-a\n+b');
    assert.ok(trav.files[0].validationError);
    assert.equal(patch.parseUnifiedDiff('GIT binary patch\nliteral 4').ok, false);
  });

  await test('B03-88: Secret scanner detects synthetic secrets, masks strictly, honors scoped exclusions, leaks zero raw values', () => {
    const fakeKey = 'AIza' + 'SyD9xDemoFakeKeyValueForTesting1234567';
    const fakeGh = 'ghp_' + 'FakeTestTokenValue0123456789abcdefghijkl';
    const files = [
      { path: 'config.js', language: 'javascript', content: `const k = "${fakeKey}";` },
      { path: 'other.js', language: 'javascript', content: `const t = "${fakeGh}";` },
    ];
    const r1 = secret.scanWorkspaceForSecrets(files, [], 'sec-p1');
    assert.equal(r1.activeCount, 2);
    const report = secret.buildMaskedSecretReport(r1);
    assert.ok(!report.includes(fakeKey), 'Raw synthetic Google key must never appear in report!');
    assert.ok(!report.includes(fakeGh), 'Raw synthetic GitHub token must never appear in report!');

    // Scoped exclusion applies ONLY to config.js + google-api-key
    const excl = [{ id: 'e1', projectId: 'sec-p1', path: 'config.js', ruleId: 'google-api-key', reason: 'fixture', createdAt: Date.now() }];
    const r2 = secret.scanWorkspaceForSecrets(files, excl, 'sec-p1');
    assert.equal(r2.activeCount, 1);
    assert.equal(r2.excludedCount, 1);
    assert.equal(r2.findings.find((f) => f.filePath === 'other.js').excluded, false);
  });

  await test('B03-95: Walkthrough creates, reorders, detects broken ref on rename, repairs, isolates projects & guest memory', () => {
    const wt = store.createWalkthrough('wt-proj-a', 'Tour');
    const s1 = store.addWalkthroughStep('wt-proj-a', wt.id, { title: 'Entry', description: 'Main', filePath: 'index.html', startLine: 1, endLine: 2 });
    const s2 = store.addWalkthroughStep('wt-proj-a', wt.id, { title: 'Logic', description: 'Script', filePath: 'app.js', startLine: 1, endLine: 3 });
    assert.ok(s1 && s2);
    assert.equal(store.reorderWalkthroughSteps('wt-proj-a', wt.id, 1, 0), true);
    assert.equal(store.getProjectToolsState('wt-proj-a').walkthroughs[0].steps[0].title, 'Logic');

    // Rename app.js -> main.js causes broken ref
    const val1 = store.validateWalkthroughSteps(store.getProjectToolsState('wt-proj-a').walkthroughs[0].steps, [
      { path: 'index.html', content: 'a\nb\nc' },
      { path: 'main.js', content: 'x\ny\nz' },
    ]);
    assert.equal(val1.find((v) => v.stepId === s2.id).status, 'missing-file');

    // Repair reference
    store.updateWalkthroughStep('wt-proj-a', wt.id, s2.id, { filePath: 'main.js' });
    const val2 = store.validateWalkthroughSteps(store.getProjectToolsState('wt-proj-a').walkthroughs[0].steps, [
      { path: 'index.html', content: 'a\nb\nc' },
      { path: 'main.js', content: 'x\ny\nz' },
    ]);
    assert.equal(val2.every((v) => v.status === 'valid'), true);

    // Project isolation & guest volatile cleanup
    assert.equal(store.getProjectToolsState('wt-proj-b').walkthroughs.length, 0);
    store.createWalkthrough('guest-proj-pt-1', 'Guest Tour');
    assert.equal(store.getProjectToolsState('guest-proj-pt-1').walkthroughs.length, 1);
    store.clearGuestProjectTools('guest-proj-pt-1');
    assert.equal(store.getProjectToolsState('guest-proj-pt-1').walkthroughs.length, 0);
  });
} finally {
  await store.closeProjectToolsDb();
  for (const b of [assetB, graphB, folderB, patchB, secretB, storeB]) {
    fs.rmSync(b.tmpDir, { recursive: true, force: true });
  }
}

console.log(`\nResults: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

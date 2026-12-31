/**
 * FINAL-QA-02 — Permanent Empty-Folder Backup/Restore & Unicode Sanitization Regression Tests
 *
 * Uses fake-indexeddb via scripts/audit-harness.mjs against actual production modules.
 * Usage: node scripts/final-qa02-folder-backup-tests.mjs
 */

import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { services, cleanup } from './audit-harness.mjs';

const {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  readProjectFiles,
  exportAllProjects,
  analyzeBackupArchive,
  executeRestorePlan,
  sanitizeFolderPaths,
} = services;

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function clearAll() {
  for (const p of await listProjects()) {
    await deleteProject(p.id);
  }
}

let passed = 0;
async function runTest(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  await runTest('sanitizeFolderPaths preserves Unicode & spaces while rejecting traversal & unsafe names', () => {
    const out = sanitizeFolderPaths([
      'components/',
      '/src/nested/empty',
      'assets\\icons',
      'docs/日本語',
      'my folder/sub dir',
      '../escape',
      'a/./b',
      'C:/Windows/System32',
      '__proto__/evil',
      'bad<name>',
      'bad\x00null',
      'COMPONENTS',
    ]);
    assert.deepEqual(out, ['assets/icons', 'components', 'docs/日本語', 'my folder/sub dir', 'src/nested/empty'].sort((a, b) => a.localeCompare(b)));
  });

  await runTest('Full backup export -> restore round trip preserves empty folders, Unicode, .gitkeep, binary, and fileCount', async () => {
    await clearAll();
    const expectedFolders = ['assets/icons', 'components', 'docs/日本語', 'src/nested/empty'].sort((a, b) => a.localeCompare(b));
    const src = await createProject({
      name: 'QA02 Roundtrip Project',
      editorStyle: 'vscode',
      projectType: 'plain',
      entry: 'src/app.ts',
      folders: expectedFolders,
      files: [
        { path: 'src/app.ts', language: 'typescript', content: 'export const x = 42;\n' },
        { path: 'components/.gitkeep', language: 'plaintext', content: '# user gitkeep\n' },
        { path: 'assets/pixel.png', language: 'plaintext', content: PNG_BASE64, encoding: 'base64' },
        { path: 'docs/café.txt', language: 'plaintext', content: 'Unicode: café 日本語\n' },
      ],
    });
    assert.ok(src);
    assert.equal(src.fileCount, 4);
    assert.deepEqual(src.folders, expectedFolders);

    const exported = await exportAllProjects({ download: false });
    assert.equal(exported.success, true);
    assert.equal(exported.fileCount, 4);

    // Inspect ZIP directly: metadata.json AND real directory entries
    const zip = await new JSZip().loadAsync(await exported.blob.arrayBuffer());
    const meta = JSON.parse(await zip.file(`projects/${src.id}/metadata.json`).async('string'));
    assert.deepEqual(meta.folders, expectedFolders);
    assert.equal(meta.fileCount, 4);
    for (const dir of expectedFolders) {
      assert.ok(zip.files[`projects/${src.id}/files/${dir}/`]?.dir, `Missing ZIP dir entry for ${dir}`);
    }

    // Restore into clean DB
    await clearAll();
    const analysis = await analyzeBackupArchive(await exported.blob.arrayBuffer());
    assert.equal(analysis.valid, true);
    const result = await executeRestorePlan(analysis);
    assert.equal(result.success, true);
    assert.equal(result.restoredProjectCount, 1);
    assert.equal(result.restoredFileCount, 4);

    const restored = await getProject(result.restoredProjects[0].id);
    const restoredFiles = await readProjectFiles(result.restoredProjects[0].id);
    const byPath = new Map(restoredFiles.map((f) => [f.path, f]));

    assert.equal(restored.fileCount, 4);
    assert.equal(restoredFiles.length, 4);
    assert.deepEqual(restored.folders, expectedFolders);
    assert.equal(byPath.get('components/.gitkeep')?.content, '# user gitkeep\n');
    assert.equal(byPath.get('assets/pixel.png')?.content, PNG_BASE64);
    assert.equal(byPath.get('assets/pixel.png')?.encoding, 'base64');
    assert.equal(byPath.get('docs/café.txt')?.content, 'Unicode: café 日本語\n');
  });

  await runTest('Legacy backup without metadata.folders recovers leaf empty ZIP dirs without promoting file ancestors', async () => {
    await clearAll();
    const src = await createProject({
      name: 'QA02 Legacy Dir Recovery',
      editorStyle: 'vscode',
      projectType: 'plain',
      folders: ['only-empty/deep'],
      files: [{ path: 'src/index.ts', language: 'typescript', content: 'export {};\n' }],
    });
    const exported = await exportAllProjects({ download: false });
    const zip = await new JSZip().loadAsync(await exported.blob.arrayBuffer());
    const manifest = JSON.parse(await zip.file('manifest.json').async('string'));
    for (const p of manifest.projects) delete p.folders;
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    const legacyBuf = await zip.generateAsync({ type: 'uint8array' });

    await clearAll();
    const analysis = await analyzeBackupArchive(legacyBuf);
    const res = await executeRestorePlan(analysis);
    assert.equal(res.success, true);
    const restored = await getProject(res.restoredProjects[0].id);
    assert.deepEqual(restored.folders, ['only-empty/deep']);
    assert.equal(restored.fileCount, 1);
  });

  await runTest('Unsafe traversal in ZIP entry (including JSZip unsafeOriginalName and root /) is rejected', async () => {
    const manifest = JSON.stringify({
      format: 'gb-coder-backup',
      formatVersion: 1,
      application: 'GB Coder',
      createdAt: Date.now(),
      exportedAt: new Date().toISOString(),
      sourceOrigin: 'local',
      exportedProjectCount: 0,
      exportedFileCount: 0,
      workspaceIncluded: false,
      preferencesIncluded: false,
      integrityAlgorithm: 'SHA-256',
      projects: [],
    });

    const zipDir = new JSZip();
    zipDir.folder('../escape');
    zipDir.file('manifest.json', manifest);
    const bufDir = await zipDir.generateAsync({ type: 'uint8array' });
    await assert.rejects(() => analyzeBackupArchive(bufDir), /absolute|traversal/i);

    const zipFile = new JSZip();
    zipFile.file('../pwn.txt', 'bad');
    zipFile.file('manifest.json', manifest);
    const bufFile = await zipFile.generateAsync({ type: 'uint8array' });
    await assert.rejects(() => analyzeBackupArchive(bufFile), /absolute|traversal/i);
  });

  await runTest('Non-destructive conflict restore preserves original project and empty folders', async () => {
    await clearAll();
    const orig = await createProject({
      name: 'Conflict Original',
      editorStyle: 'vscode',
      projectType: 'plain',
      folders: ['keep-empty'],
      files: [{ path: 'a.txt', language: 'plaintext', content: 'original' }],
    });
    const exported = await exportAllProjects({ download: false });
    const analysis = await analyzeBackupArchive(await exported.blob.arrayBuffer());
    const res = await executeRestorePlan(analysis);
    assert.equal(res.success, true);
    assert.notEqual(res.restoredProjects[0].id, orig.id);
    const origCheck = await getProject(orig.id);
    const copyCheck = await getProject(res.restoredProjects[0].id);
    assert.deepEqual(origCheck.folders, ['keep-empty']);
    assert.deepEqual(copyCheck.folders, ['keep-empty']);
  });

  console.log(`\nFINAL-QA-02 folder/backup regression tests: ${passed}/5 passed`);
} finally {
  cleanup();
}

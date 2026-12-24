/**
 * Phase 03 focused regression tests:
 * Project Time Machine, content-addressed IndexedDB checkpoints, legacy migration,
 * diff preview, safe journaled restoration, privacy exclusions, backup integration
 * (including encrypted archives), retention, and future #148 query interfaces.
 *
 * Run with: node scripts/phase03-checkpoint-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import 'fake-indexeddb/auto';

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
    _map: map,
  };
}

const localStorageMock = makeStorage();
globalThis.localStorage = localStorageMock;
globalThis.sessionStorage = makeStorage();
if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}
if (typeof globalThis.window.dispatchEvent !== 'function') {
  globalThis.window.dispatchEvent = () => true;
}

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase03-'));

await build({
  stdin: {
    contents: `
      export * from './src/services/checkpoints/checkpointTypes.ts';
      export * from './src/services/checkpoints/checkpointPrivacy.ts';
      export * from './src/services/checkpoints/checkpointStore.ts';
      export * from './src/services/projects/projectDatabase.ts';
      export * from './src/services/backup/backupExportService.ts';
      export * from './src/services/backup/backupRestoreService.ts';
      export * from './src/services/backup/backupCrypto.ts';
      export * from './src/services/backup/backupTypes.ts';
      export { default as JSZip } from 'jszip';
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
  checkpointStore,
  CHECKPOINT_BACKUP_PATH,
  saveCheckpointSettings,
  resetCheckpointSettings,
  classifyCheckpointFiles,
  createProject,
  listProjects,
  readProjectFiles,
  exportAllProjects,
  analyzeBackupArchive,
  executeRestorePlan,
  JSZip,
} = mod;

test.after(async () => {
  await checkpointStore.close();
  rmSync(outdir, { recursive: true, force: true });
});

async function resetAll() {
  localStorageMock.clear();
  resetCheckpointSettings();
  const cps = await checkpointStore.listAllCheckpoints();
  for (const cp of cps) {
    await checkpointStore.deleteCheckpoint(cp.projectId, cp.id, { allowProtected: true });
  }
  await checkpointStore.garbageCollectUnreferencedBlobs();
}

test('A1. CRUD, SHA-256 deduplication, and multi-project isolation', async () => {
  await resetAll();
  const shared = 'export const shared = "hello world";\n'.repeat(10);
  const cpA1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-alpha',
    name: 'Alpha v1',
    description: 'Initial state',
    files: [
      { path: 'index.html', content: '<h1>Alpha</h1>', language: 'html' },
      { path: 'src/shared.js', content: shared, language: 'javascript' },
    ],
  });
  const cpA2 = await checkpointStore.createCheckpoint({
    projectId: 'proj-alpha',
    name: 'Alpha v2',
    files: [
      { path: 'index.html', content: '<h1>Alpha 2</h1>', language: 'html' },
      { path: 'src/shared.js', content: shared, language: 'javascript' },
    ],
  });
  const cpB1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-beta',
    name: 'Beta v1',
    files: [{ path: 'src/shared.js', content: shared, language: 'javascript' }],
  });

  assert.equal(cpA1.created, true);
  assert.equal(cpA2.created, true);
  assert.equal(cpB1.created, true);

  // Project isolation
  const alphaList = await checkpointStore.listCheckpoints('proj-alpha');
  const betaList = await checkpointStore.listCheckpoints('proj-beta');
  assert.equal(alphaList.length, 2);
  assert.equal(betaList.length, 1);
  assert.equal(await checkpointStore.getCheckpoint('proj-alpha', cpB1.checkpoint.id), null);

  // Dedup savings: `shared` blob stored once across all checkpoints
  const stats = await checkpointStore.getStorageStats();
  assert.equal(stats.uniqueBlobCount, 3); // index v1, index v2, shared
  assert.ok(stats.dedupSavedBytes > 0, 'deduplication must save bytes');

  // Update metadata & protect guard
  const updated = await checkpointStore.updateCheckpointMeta('proj-alpha', cpA1.checkpoint.id, {
    name: 'Alpha v1 Renamed',
    description: 'Updated description',
    protected: true,
  });
  assert.equal(updated.name, 'Alpha v1 Renamed');
  assert.equal(updated.protected, true);
  await assert.rejects(
    () => checkpointStore.deleteCheckpoint('proj-alpha', cpA1.checkpoint.id),
    /Protected checkpoints cannot be deleted/i,
  );
});

test('A2. UTF-8 Unicode and binary base64 content integrity + GC safety', async () => {
  await resetAll();
  const unicodeContent = '// मराठी हिंदी नमस्कार 🚀\nexport const msg = "नमस्ते";';
  const binaryBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00]).toString('base64');

  const c1 = await checkpointStore.createCheckpoint({
    projectId: 'proj-bin',
    name: 'Bin v1',
    files: [
      { path: 'src/i18n.js', content: unicodeContent, encoding: 'utf-8', language: 'javascript' },
      { path: 'assets/logo.png', content: binaryBase64, encoding: 'base64', language: 'plaintext' },
    ],
  });
  const c2 = await checkpointStore.createCheckpoint({
    projectId: 'proj-bin',
    name: 'Bin v2',
    files: [
      { path: 'src/i18n.js', content: unicodeContent, encoding: 'utf-8', language: 'javascript' },
    ],
  });

  const read1 = await checkpointStore.readCheckpointFiles('proj-bin', c1.checkpoint.id);
  assert.equal(read1.find((f) => f.path === 'src/i18n.js')?.content, unicodeContent);
  const binRead = read1.find((f) => f.path === 'assets/logo.png');
  assert.equal(binRead?.encoding, 'base64');
  assert.equal(binRead?.content, binaryBase64);

  // Deleting c1 removes ONLY the unreferenced PNG blob, keeping i18n.js for c2.
  const del = await checkpointStore.deleteCheckpoint('proj-bin', c1.checkpoint.id);
  assert.equal(del.deleted, true);
  assert.equal(del.gcRemovedBlobs, 1);

  const read2 = await checkpointStore.readCheckpointFiles('proj-bin', c2.checkpoint.id);
  assert.equal(read2[0].content, unicodeContent);
});

test('B. Non-destructive legacy snapshot migration (valid, malformed, unassigned, repeated)', async () => {
  await resetAll();

  // Malformed JSON preserved intact
  localStorageMock.setItem('gbcoder_snapshots', '{not-valid-json');
  const badRes = await checkpointStore.migrateLegacySnapshots();
  assert.equal(badRes.migratedCount, 0);
  assert.ok(badRes.errors.length >= 1);
  assert.equal(localStorageMock.getItem('gbcoder_snapshots'), '{not-valid-json');

  // Mixed valid (with embedded project.id), unassigned (no project.id), and invalid
  const payload = JSON.stringify([
    {
      id: 'leg-1',
      name: 'Owned Snapshot',
      timestamp: '2026-01-01T10:00:00.000Z',
      isAuto: false,
      projectState: {
        project: {
          id: 'proj-owned',
          projectType: 'plain',
          files: [{ path: 'index.html', content: '<h1>Legacy</h1>', language: 'html' }],
        },
      },
    },
    {
      id: 'leg-unassigned',
      name: 'No Owner',
      timestamp: '2026-01-01T11:00:00.000Z',
      isAuto: false,
      projectState: {
        project: {
          projectType: 'plain',
          files: [{ path: 'index.html', content: '<h1>Orphan</h1>', language: 'html' }],
        },
      },
    },
    { id: 'leg-invalid' },
    'junk-entry',
  ]);
  localStorageMock.setItem('gbcoder_snapshots', payload);

  const first = await checkpointStore.migrateLegacySnapshots();
  assert.equal(first.migratedCount, 1);
  assert.equal(first.unassignedCount, 1);
  assert.equal(first.invalidCount, 2);
  // Original localStorage record MUST still exist intact
  assert.equal(localStorageMock.getItem('gbcoder_snapshots'), payload);

  // Repeated migration does not create duplicates
  const second = await checkpointStore.migrateLegacySnapshots();
  assert.equal(second.migratedCount, 0);
  assert.equal(second.skippedDuplicateCount, 1);
  const owned = await checkpointStore.listCheckpoints('proj-owned');
  assert.equal(owned.length, 1);
});

test('C1. Real diff preview, safe restore (added/modified/deleted/excluded), pre-restore undo', async () => {
  await resetAll();
  const baseFiles = [
    { path: 'index.html', content: '<h1>v1</h1>', language: 'html' },
    { path: 'src/app.js', content: 'console.log("v1");', language: 'javascript' },
    { path: 'src/old.js', content: 'export const old = true;', language: 'javascript' },
  ];
  const cp = await checkpointStore.createCheckpoint({
    projectId: 'proj-restore',
    name: 'Baseline',
    files: [...baseFiles, { path: '.env', content: 'API_KEY=sk-1234567890abcdef1234567890', language: 'plaintext' }],
  });
  // Sensitive .env excluded by default
  assert.ok(cp.excludedPaths.includes('.env'));

  // Current workspace: modified app.js, added new.js, deleted old.js, kept .env
  const currentFiles = [
    { path: 'index.html', content: '<h1>v1</h1>', language: 'html' },
    { path: 'src/app.js', content: 'console.log("v2 dirty");', language: 'javascript' },
    { path: 'src/new.js', content: 'export const added = 1;', language: 'javascript' },
    { path: '.env', content: 'API_KEY=LOCAL_KEEP', language: 'plaintext' },
  ];

  const diff = await checkpointStore.diffProjectAgainstCheckpoint(
    'proj-restore',
    cp.checkpoint.id,
    currentFiles,
  );
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.modifiedCount, 1);
  assert.equal(diff.deletedCount, 1);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.preservedExcludedCount, 1);

  // AbortSignal cancellation leaves state unchanged
  const abortController = new AbortController();
  abortController.abort();
  let applied = false;
  await assert.rejects(
    () =>
      checkpointStore.executeSafeRestore({
        projectId: 'proj-restore',
        checkpointId: cp.checkpoint.id,
        currentFiles,
        signal: abortController.signal,
        applyProjectFiles: async () => {
          applied = true;
        },
      }),
    /cancelled/i,
  );
  assert.equal(applied, false);

  // Execute safe restore
  let capturedFiles = null;
  const restored = await checkpointStore.executeSafeRestore({
    projectId: 'proj-restore',
    checkpointId: cp.checkpoint.id,
    currentFiles,
    applyProjectFiles: async (nextFiles) => {
      capturedFiles = nextFiles;
    },
  });
  assert.equal(restored.ok, true);
  assert.ok(restored.preRestoreCheckpointId);
  assert.deepEqual(restored.removedPaths, ['src/new.js']);
  assert.deepEqual(restored.preservedExcludedPaths, ['.env']);
  assert.equal(capturedFiles.find((f) => f.path === 'src/app.js')?.content, 'console.log("v1");');
  assert.equal(capturedFiles.find((f) => f.path === 'src/old.js')?.content, 'export const old = true;');
  assert.equal(capturedFiles.find((f) => f.path === 'src/new.js'), undefined);
  assert.equal(capturedFiles.find((f) => f.path === '.env')?.content, 'API_KEY=LOCAL_KEEP');
  // Journal cleared on success
  assert.equal(await checkpointStore.getRestoreJournal('proj-restore'), null);

  // Verify pre-restore checkpoint preserves dirty buffer for undo
  const preFiles = await checkpointStore.readCheckpointFiles('proj-restore', restored.preRestoreCheckpointId);
  assert.equal(preFiles.find((f) => f.path === 'src/app.js')?.content, 'console.log("v2 dirty");');
});

test('C2. Interrupted restore writes failed journal & concurrency lock blocks overlapping restore', async () => {
  await resetAll();
  const cp = await checkpointStore.createCheckpoint({
    projectId: 'proj-fail',
    name: 'Stable',
    files: [{ path: 'index.html', content: '<p>stable</p>', language: 'html' }],
  });

  await assert.rejects(
    () =>
      checkpointStore.executeSafeRestore({
        projectId: 'proj-fail',
        checkpointId: cp.checkpoint.id,
        currentFiles: [{ path: 'index.html', content: '<p>dirty</p>', language: 'html' }],
        applyProjectFiles: async () => {
          // Concurrent restore on same project must be rejected while active
          await assert.rejects(
            () =>
              checkpointStore.executeSafeRestore({
                projectId: 'proj-fail',
                checkpointId: cp.checkpoint.id,
                currentFiles: [],
                applyProjectFiles: async () => {},
              }),
            /already in progress/i,
          );
          throw new Error('Simulated IDB write failure');
        },
      }),
    /Simulated IDB write failure/i,
  );

  const journal = await checkpointStore.getRestoreJournal('proj-fail');
  assert.ok(journal);
  assert.equal(journal.status, 'failed');
  assert.ok(journal.preRestoreCheckpointId);
  await checkpointStore.clearRestoreJournal('proj-fail');
});

test('C3. Future #148 per-file revision query APIs', async () => {
  await resetAll();
  await checkpointStore.createCheckpoint({
    projectId: 'proj-timeline',
    name: 'Rev 1',
    createdAt: 1000,
    files: [{ path: 'src/util.js', content: 'export const x = 1;', language: 'javascript' }],
  });
  const r2 = await checkpointStore.createCheckpoint({
    projectId: 'proj-timeline',
    name: 'Rev 2',
    createdAt: 2000,
    files: [
      { path: 'src/util.js', content: 'export const x = 2;', language: 'javascript' },
      { path: 'src/other.js', content: 'export const y = 9;', language: 'javascript' },
    ],
  });

  const revs = await checkpointStore.listFileRevisions('proj-timeline', 'src/util.js');
  assert.equal(revs.length, 2);
  assert.equal(revs[0].checkpointName, 'Rev 2');
  const content = await checkpointStore.readFileAtCheckpoint('proj-timeline', r2.checkpoint.id, 'src/util.js');
  assert.equal(content?.content, 'export const x = 2;');
  assert.equal(await checkpointStore.readFileAtCheckpoint('proj-timeline', r2.checkpoint.id, 'missing.js'), null);
});

test('D. Backup export/import with checkpoints (plain, encrypted, tampered hash, legacy compat)', async () => {
  await resetAll();
  const proj = await createProject({
    name: 'Backup CP Project',
    projectType: 'plain',
    editorStyle: 'vscode',
    files: [{ path: 'index.html', content: '<h1>Current</h1>', language: 'html' }],
  });
  assert.ok(proj);
  await checkpointStore.createCheckpoint({
    projectId: proj.id,
    name: 'Saved v0',
    files: [{ path: 'index.html', content: '<h1>History v0</h1>', language: 'html' }],
  });

  // 1. Encrypted export INCLUDING checkpoints
  const encRes = await exportAllProjects({
    download: false,
    includeWorkspace: false,
    includePreferences: false,
    includeCheckpoints: true,
    passphrase: 'correct-horse-battery',
  });
  assert.equal(encRes.encrypted, true);
  assert.equal(encRes.manifest.checkpointsIncluded, true);
  assert.equal(encRes.manifest.exportedCheckpointCount, 1);

  // 2. Wrong passphrase rejected without modifying existing data
  const encBuf = new Uint8Array(await encRes.blob.arrayBuffer());
  await assert.rejects(
    () => analyzeBackupArchive(encBuf, { passphrase: 'wrong-passphrase-123' }),
  );
  assert.equal((await listProjects()).length, 1);
  assert.equal((await checkpointStore.listCheckpoints(proj.id)).length, 1);

  // 3. Correct passphrase restores conflict-copy project WITH remapped isolated checkpoint history
  const analysis = await analyzeBackupArchive(encBuf, { passphrase: 'correct-horse-battery' });
  assert.equal(analysis.valid, true);
  assert.equal(analysis.plan.hasCheckpoints, true);
  assert.equal(analysis.plan.exportedCheckpointCount, 1);
  const execRes = await executeRestorePlan(analysis, { restoreCheckpoints: true });
  assert.equal(execRes.success, true);
  assert.equal(execRes.restoredCheckpointCount, 1);
  const copiedProj = execRes.restoredProjects[0];
  assert.notEqual(copiedProj.id, proj.id);
  const copiedCps = await checkpointStore.listCheckpoints(copiedProj.id);
  assert.equal(copiedCps.length, 1);
  const copiedFiles = await checkpointStore.readCheckpointFiles(copiedProj.id, copiedCps[0].id);
  assert.equal(copiedFiles[0].content, '<h1>History v0</h1>');
  assert.equal((await readProjectFiles(copiedProj.id))[0].content, '<h1>Current</h1>');

  // 4. Tampered checkpoint blob hash in ZIP rejected BEFORE mutating IndexedDB
  const plainRes = await exportAllProjects({
    download: false,
    includeWorkspace: false,
    includeCheckpoints: true,
  });
  const zip = await new JSZip().loadAsync(await plainRes.blob.arrayBuffer());
  const rawBundle = JSON.parse(await zip.file(CHECKPOINT_BACKUP_PATH).async('string'));
  rawBundle.blobs[0].content = '<h1>TAMPERED</h1>';
  zip.file(CHECKPOINT_BACKUP_PATH, JSON.stringify(rawBundle));
  const tamperedBuf = await zip.generateAsync({ type: 'uint8array' });
  await assert.rejects(
    () => analyzeBackupArchive(tamperedBuf),
    /checksum mismatch|integrity failure/i,
  );

  // 5. Legacy backup WITHOUT checkpoints remains restorable
  const legacyRes = await exportAllProjects({
    download: false,
    includeWorkspace: false,
    includeCheckpoints: false,
  });
  const legacyAnalysis = await analyzeBackupArchive(new Uint8Array(await legacyRes.blob.arrayBuffer()));
  assert.equal(legacyAnalysis.valid, true);
  assert.equal(legacyAnalysis.plan.hasCheckpoints, false);
});

test('E. skipIfUnchanged, secret path-only classification, and retention cleanup', async () => {
  await resetAll();
  const files = [
    { path: 'index.html', content: '<h1>Same</h1>', language: 'html' },
    { path: 'src/config.js', content: 'const token = "ghp_1234567890abcdefghijklmnopqrstuvwxyz";', language: 'javascript' },
  ];
  const classified = classifyCheckpointFiles(files);
  assert.deepEqual(classified.secretWarningPaths, ['src/config.js']);
  // Ensure secret VALUE is never leaked in classification result
  assert.equal(JSON.stringify(classified.secretWarningPaths).includes('ghp_'), false);

  const first = await checkpointStore.createCheckpoint({
    projectId: 'proj-ret',
    name: 'Base',
    trigger: 'manual',
    protected: true,
    files: [{ path: 'index.html', content: '<h1>Same</h1>', language: 'html' }],
  });
  const dup = await checkpointStore.createCheckpoint({
    projectId: 'proj-ret',
    name: 'Dup',
    trigger: 'auto:interval',
    skipIfUnchanged: true,
    files: [{ path: 'index.html', content: '<h1>Same</h1>', language: 'html' }],
  });
  assert.equal(first.created, true);
  assert.equal(dup.created, false);

  // Create 7 checkpoints (1 protected manual + 6 auto) and enforce maxCheckpointsPerProject = 5
  for (let i = 1; i <= 6; i++) {
    await checkpointStore.createCheckpoint({
      projectId: 'proj-ret',
      name: `Auto ${i}`,
      trigger: 'auto:interval',
      createdAt: 1000 * i,
      files: [{ path: 'index.html', content: `<h1>v${i}</h1>`, language: 'html' }],
    });
  }
  const cfg = saveCheckpointSettings({ maxCheckpointsPerProject: 5 });
  const preview = await checkpointStore.previewRetentionCleanup('proj-ret', cfg);
  assert.equal(preview.length, 2);
  assert.ok(preview.every((p) => !p.protected && p.trigger === 'auto:interval'));

  const applied = await checkpointStore.applyRetentionCleanup('proj-ret', cfg);
  assert.equal(applied.prunedCount, 2);
  assert.equal(applied.gcRemovedBlobs, 2);
  const remaining = await checkpointStore.listCheckpoints('proj-ret');
  assert.equal(remaining.length, 5);
  assert.ok(remaining.some((r) => r.protected));
});

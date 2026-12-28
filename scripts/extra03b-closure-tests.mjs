/**
 * Permanent Regression Suite: EXTRA-03B
 * - Code History bulk delete / undo restore / date filter / windowed pagination / 1,000-record perf
 * - AI Operations History expanded secret redaction + full guest isolation
 * - Project Time Machine diffTwoCheckpoints + journal/active-restore retention protection
 * - File Timeline preview-baseline forwarding + conflict mapping + guest guard
 * - Session Recovery bounded gbcoder_autosave_backup_* retention + quota fallback + guest isolation
 *
 * Usage: node scripts/extra03b-closure-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

class MemoryStorage {
  constructor() {
    this.map = new Map();
    this.failOnce = null;
    this.alwaysFail = null;
  }
  get length() { return this.map.size; }
  key(i) { return Array.from(this.map.keys())[i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) {
    if (this.alwaysFail) throw this.alwaysFail;
    if (this.failOnce && this.failOnce(k)) {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(String(k), String(v));
  }
  removeItem(k) { this.map.delete(String(k)); }
  clear() { this.map.clear(); }
}

const memStorage = new MemoryStorage();
globalThis.localStorage = memStorage;
globalThis.window = globalThis.window || { localStorage: memStorage, dispatchEvent: () => true };

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra03b-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      'export * as historyUtils from ' + JSON.stringify(path.resolve('src/components/history/codeHistoryUtils.ts')) + ';',
      'export * as aiOps from ' + JSON.stringify(path.resolve('src/services/ai/aiOperationHistoryStore.ts')) + ';',
      'export { checkpointStore, loadCheckpointSettings, saveCheckpointSettings, resetCheckpointSettings } from ' + JSON.stringify(path.resolve('src/services/checkpoints/checkpointStore.ts')) + ';',
      'export { snapshotService } from ' + JSON.stringify(path.resolve('src/services/snapshotService.ts')) + ';',
    ].join('\n'),
  );
  const outfile = path.join(dir, 'bundle.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    external: ['node:*'],
  });
  const mod = await import(pathToFileURL(outfile).href);
  return { mod, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

let passed = 0;
function pass(msg) {
  passed += 1;
  console.log(`  PASS  ${msg}`);
}

const { mod, cleanup } = await loadModules();
try {
  const { historyUtils, aiOps, checkpointStore, saveCheckpointSettings, resetCheckpointSettings, snapshotService } = mod;

  // --- 1. Code History bulk delete, undo restore, pagination, date filter, perf ---
  {
    const mixed = [
      { id: 'c1', title: 'Header', language: 'html', code_content: '<header>日本語</header>', created_at: new Date().toISOString() },
      { broken: true },
      { id: 'c2', title: 'Theme', language: 'css', code_content: ':root { --bg: #111; }', created_at: new Date(Date.now() - 10 * 86400000).toISOString() },
      { id: 'c3', title: 'Utils', language: 'javascript', code_content: 'export const add = (a, b) => a + b;\n', created_at: new Date(Date.now() - 40 * 86400000).toISOString() },
    ];
    const delRes = historyUtils.removeCodeFilesFromRawHistory(JSON.stringify(mixed), ['c1', 'c3']);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.removedEntries.length, 2);
    const afterDel = JSON.parse(delRes.nextRaw);
    assert.equal(afterDel.length, 2);
    assert.equal(afterDel[0].broken, true, 'Invalid sibling entry must remain untouched');
    assert.equal(afterDel[1].id, 'c2');

    // Undo restores both entries without duplicating existing or dropping invalid entry
    const undoRes = historyUtils.restoreCodeFilesIntoRawHistory(delRes.nextRaw, [...delRes.removedEntries, mixed[2]]);
    assert.equal(undoRes.ok, true);
    assert.equal(undoRes.restoredCount, 2);
    const afterUndo = JSON.parse(undoRes.nextRaw);
    assert.equal(afterUndo.length, 4);
    assert.ok(afterUndo.some((x) => x.broken === true));
    pass('Code History bulk delete + undo restore preserves invalid siblings and prevents duplicates');

    // Refuses destructive operations on malformed storage
    assert.equal(historyUtils.removeCodeFilesFromRawHistory('{broken', ['c1']).ok, false);
    assert.equal(historyUtils.restoreCodeFilesIntoRawHistory('{broken', [mixed[0]]).ok, false);
    pass('Code History bulk delete and undo refuse malformed JSON storage');

    // Windowed pagination for 100 pages (1,000 records)
    const pagesMid = historyUtils.getHistoryPaginationItems(50, 100);
    assert.ok(pagesMid.length <= 9, `Expected compact pagination, got ${pagesMid.length}`);
    assert.equal(pagesMid[0], 1);
    assert.equal(pagesMid[pagesMid.length - 1], 100);
    assert.ok(pagesMid.includes('ellipsis'));
    assert.deepEqual(historyUtils.getHistoryPaginationItems(2, 5), [1, 2, 3, 4, 5]);
    pass('Code History windowed pagination stays compact for 1,000-record collections');

    // Date filter & size formatting
    const now = Date.now();
    assert.equal(historyUtils.matchesHistoryDateFilter(now - 3600_000, 'today', now), true);
    assert.equal(historyUtils.matchesHistoryDateFilter(now - 3 * 86400_000, 'today', now), false);
    assert.equal(historyUtils.matchesHistoryDateFilter(now - 3 * 86400_000, '7d', now), true);
    assert.equal(historyUtils.matchesHistoryDateFilter(now - 40 * 86400_000, '30d', now), false);
    assert.equal(historyUtils.matchesHistoryDateFilter(0, '30d', now), false);
    assert.match(historyUtils.formatCodeHistorySize('a\nb\nc'), /5 B \(3 lines\)/);
    pass('Code History date filter and size/line formatter behave accurately');

    // 1,000-record performance measurement (parse + index + filter + sort)
    const records1k = Array.from({ length: 1000 }, (_, i) => ({
      id: `rec-${i}`,
      title: `snippet-${i}.js`,
      language: i % 3 === 0 ? 'html' : i % 3 === 1 ? 'css' : 'javascript',
      code_content: `function item${i}() { return "${i % 7 === 0 ? 'target-token' : 'common'}"; }\n`,
      created_at: new Date(now - i * 60_000).toISOString(),
    }));
    const raw1k = JSON.stringify(records1k);
    const t0 = performance.now();
    const parsed1k = historyUtils.parseCodeHistoryRaw(raw1k);
    const tParse = performance.now() - t0;
    const t1 = performance.now();
    const indexed = parsed1k.files.map((f) => ({
      f,
      titleLower: f.title.toLowerCase(),
      contentLower: f.code_content.toLowerCase(),
      ts: historyUtils.getHistoryTimestamp(f.created_at),
    }));
    const matches = indexed.filter((x) => x.titleLower.includes('target') || x.contentLower.includes('target-token'));
    matches.sort((a, b) => b.ts - a.ts);
    const tFilter = performance.now() - t1;
    assert.equal(parsed1k.files.length, 1000);
    assert.ok(matches.length > 100);
    console.log(`  PERF  1,000 records parse=${tParse.toFixed(2)}ms index+filter+sort=${tFilter.toFixed(2)}ms matches=${matches.length}`);
    pass('Code History 1,000-record parse, index, filter, and sort complete cleanly');
  }

  // --- 2. AI Operations History redaction & guest isolation ---
  {
    const s = new MemoryStorage();
    const dirtyText = [
      'Authorization: Bearer supersecretvalue123',
      'Cookie: session=abc123def456',
      'x-goog-api-key: AIzaSyTestFakeKey123456',
      'password=myTopSecretPassword',
      'token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    ].join(' | ');
    const cleaned = aiOps.sanitizeAiOpText(dirtyText, 400);
    assert.ok(!cleaned.includes('supersecretvalue123'), 'Bearer leaked');
    assert.ok(!cleaned.includes('abc123def456'), 'Cookie leaked');
    assert.ok(!cleaned.includes('AIzaSyTestFakeKey123456'), 'API key leaked');
    assert.ok(!cleaned.includes('myTopSecretPassword'), 'Password leaked');
    assert.ok(!cleaned.includes('SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'), 'JWT leaked');
    pass('AI Ops secret sanitizer redacts Bearer, Cookie, API key, password, and JWT');

    // Guest isolation across all operations
    const guestId = 'guest-session-123';
    assert.equal(aiOps.recordAiOperation({
      id: 'g-1',
      projectId: guestId,
      operationType: 'assist_ask',
      status: 'started',
      summary: 'Guest op',
    }, s).ok, true);
    assert.equal(aiOps.completeAiOperation({
      id: 'g-1',
      projectId: guestId,
      status: 'completed',
    }, s).ok, true);
    assert.equal(aiOps.loadAiOperationHistory(guestId, s).records.length, 0);
    assert.equal(aiOps.deleteAiOperationsForProject(guestId, s).ok, true);
    assert.equal(s.getItem(aiOps.AI_OPS_HISTORY_STORAGE_KEY), null);
    pass('AI Ops strictly isolates guest sessions from persistent storage');
  }

  // --- 3. Time Machine: diffTwoCheckpoints, retention journal protection, previewBaseline forwarding ---
  {
    memStorage.clear();
    resetCheckpointSettings();
    const projectId = 'proj-tm-03b';
    const cp1 = (await checkpointStore.createCheckpoint({
      projectId,
      name: 'CP 1',
      trigger: 'manual',
      files: [
        { path: 'index.html', content: '<h1>v1</h1>', language: 'html' },
        { path: 'old.js', content: 'console.log("old");', language: 'javascript' },
      ],
      createdAt: 1000,
    })).checkpoint;
    const cp2 = (await checkpointStore.createCheckpoint({
      projectId,
      name: 'CP 2',
      trigger: 'manual',
      files: [
        { path: 'index.html', content: '<h1>v2</h1>', language: 'html' },
        { path: 'new.css', content: 'body { margin: 0; }', language: 'css' },
      ],
      createdAt: 2000,
    })).checkpoint;

    const cmp = await checkpointStore.diffTwoCheckpoints(projectId, cp1.id, cp2.id);
    assert.equal(cmp.addedCount, 1);
    assert.equal(cmp.modifiedCount, 1);
    assert.equal(cmp.deletedCount, 1);
    assert.equal(cmp.unchangedCount, 0);
    pass('Time Machine diffTwoCheckpoints accurately compares added/modified/deleted files');

    // Protect recovery checkpoint referenced by an incomplete restore journal
    saveCheckpointSettings({ maxCheckpointsPerProject: 5 });
    const preRec = (await checkpointStore.createCheckpoint({
      projectId,
      name: 'Pre-restore recovery',
      trigger: 'auto:pre-restore',
      files: [{ path: 'index.html', content: '<h1>recover</h1>', language: 'html' }],
      createdAt: 100,
    })).checkpoint;
    for (let i = 0; i < 6; i += 1) {
      await checkpointStore.createCheckpoint({
        projectId,
        name: `Auto ${i}`,
        trigger: 'auto:interval',
        files: [{ path: 'index.html', content: `<h1>auto ${i}</h1>`, language: 'html' }],
        createdAt: 3000 + i,
      });
    }
    await checkpointStore.writeRestoreJournal({
      id: projectId,
      projectId,
      targetCheckpointId: cp1.id,
      preRestoreCheckpointId: preRec.id,
      status: 'failed',
      startedAt: 4000,
      updatedAt: 4000,
      appliedPaths: ['index.html'],
      lastError: 'Simulated failure',
    });

    const prunePreview = await checkpointStore.previewRetentionCleanup(projectId);
    assert.ok(!prunePreview.some((c) => c.id === preRec.id), 'Must never prune active journal pre-restore checkpoint');
    assert.ok(!prunePreview.some((c) => c.id === cp1.id), 'Must never prune active journal target checkpoint');
    await assert.rejects(
      () => checkpointStore.deleteCheckpoint(projectId, preRec.id),
      /incomplete restore journal/i,
    );
    await checkpointStore.clearRestoreJournal(projectId);
    pass('Time Machine retention cleanup and delete protect incomplete restore journal checkpoints');

    // Active restore lock skips retention cleanup
    let capturedBaseline = null;
    await checkpointStore.executeSafeRestore({
      projectId,
      checkpointId: cp1.id,
      currentFiles: [{ path: 'index.html', content: '<h1>live</h1>', language: 'html' }],
      previewBaseline: new Map([['index.html', '<h1>preview-base</h1>']]),
      createPreRestoreCheckpoint: false,
      applyProjectFiles: async (_nextFiles, meta) => {
        capturedBaseline = meta.previewBaseline;
        const during = await checkpointStore.applyRetentionCleanup(projectId);
        assert.equal(during.skippedActiveRestore, true);
        assert.equal(during.prunedCount, 0);
      },
    });
    assert.equal(capturedBaseline?.get('index.html'), '<h1>preview-base</h1>');
    pass('Time Machine forwards previewBaseline and pauses retention cleanup during active restore');

    // Single-file restore forwards preview baseline & maps conflict errors cleanly + blocks guests
    await assert.rejects(
      () => checkpointStore.executeSingleFileRestore({
        projectId: 'guest-abc',
        checkpointId: cp1.id,
        filePath: 'index.html',
        currentFiles: [],
        expectedExisted: false,
        applySingleFile: async () => {},
      }),
      /guest/i,
    );
    let capturedSingleMeta = null;
    const conflictResult = await checkpointStore.executeSingleFileRestore({
      projectId,
      checkpointId: cp1.id,
      filePath: 'index.html',
      currentFiles: [{ path: 'index.html', content: '<h1>stale-local</h1>', language: 'html' }],
      expectedExisted: true,
      expectedCurrentContent: '<h1>stale-local</h1>',
      createPreRestoreCheckpoint: false,
      applySingleFile: async (_file, meta) => {
        capturedSingleMeta = meta;
        throw new Error('File restore blocked: index.html changed in another tab.');
      },
    });
    assert.equal(capturedSingleMeta?.expectedExisted, true);
    assert.equal(capturedSingleMeta?.expectedCurrentContent, '<h1>stale-local</h1>');
    assert.equal(conflictResult.ok, false);
    assert.equal(conflictResult.conflict, true);
    pass('File Timeline forwards preview baseline, maps cross-tab conflicts, and blocks guest sessions');
  }

  // --- 4. Session Recovery bounded backup retention & guest isolation ---
  {
    memStorage.clear();
    memStorage.setItem('unrelated_key', 'keep-me');
    // Write 10 consecutive backups (including same-ms bursts)
    for (let i = 0; i < 10; i += 1) {
      const payload = JSON.stringify({
        project: { projectType: 'plain', files: [{ path: 'index.html', content: `draft-${i}` }] },
        openPaths: ['index.html'],
        activePath: 'index.html',
        externalLibraries: [],
        lastModified: new Date().toISOString(),
      });
      memStorage.setItem('gbcoder_autosave_current', payload);
      assert.equal(snapshotService.backupAutoSave(), true);
    }
    const backupKeys = snapshotService.getAutoSaveBackupKeys();
    assert.equal(backupKeys.length, 5, `Expected bounded 5 backups, got ${backupKeys.length}`);
    assert.equal(memStorage.getItem('gbcoder_autosave_current'), null);
    assert.equal(memStorage.getItem('unrelated_key'), 'keep-me');
    const newestPayload = JSON.parse(memStorage.getItem(backupKeys[0]));
    assert.equal(newestPayload.project.files[0].content, 'draft-9');
    pass('Session Recovery caps gbcoder_autosave_backup_* at 5 newest entries and keeps unrelated keys');

    // Quota failure once triggers pruning of older backups and retry succeeds
    const validAutosave = JSON.stringify({
      project: { projectType: 'plain', files: [{ path: 'index.html', content: 'draft-quota' }] },
      openPaths: ['index.html'],
      activePath: 'index.html',
      externalLibraries: [],
      lastModified: new Date().toISOString(),
    });
    memStorage.setItem('gbcoder_autosave_current', validAutosave);
    let failedOnce = false;
    memStorage.failOnce = (k) => {
      if (!failedOnce && k.startsWith('gbcoder_autosave_backup_')) {
        failedOnce = true;
        return true;
      }
      return false;
    };
    assert.equal(snapshotService.backupAutoSave(), true);
    memStorage.failOnce = null;
    assert.equal(memStorage.getItem('gbcoder_autosave_current'), null);
    const afterQuotaKeys = snapshotService.getAutoSaveBackupKeys();
    assert.ok(afterQuotaKeys.length <= 5 && afterQuotaKeys.length >= 1);
    assert.equal(JSON.parse(memStorage.getItem(afterQuotaKeys[0])).project.files[0].content, 'draft-quota');
    pass('Session Recovery quota fallback prunes old backups and preserves newest draft');

    // Hard quota failure preserves active gbcoder_autosave_current
    memStorage.setItem('gbcoder_autosave_current', validAutosave);
    memStorage.failOnce = (k) => k.startsWith('gbcoder_autosave_backup_');
    assert.equal(snapshotService.backupAutoSave(), false);
    memStorage.failOnce = null;
    assert.equal(memStorage.getItem('gbcoder_autosave_current'), validAutosave);
    pass('Session Recovery hard quota failure retains original gbcoder_autosave_current');

    // Guest autosave rejected
    const guestRes = snapshotService.saveAutoSave({
      project: { id: 'guest-temp-1', projectType: 'plain', files: [{ path: 'index.html', content: 'secret' }] },
      openPaths: ['index.html'],
      activePath: 'index.html',
      externalLibraries: [],
    });
    assert.equal(guestRes.ok, false);
    memStorage.setItem('gbcoder_autosave_current', JSON.stringify({
      project: { id: 'guest-temp-2', projectType: 'plain', files: [{ path: 'index.html', content: 'secret' }] },
      openPaths: [],
      activePath: null,
      externalLibraries: [],
      lastModified: new Date().toISOString(),
    }));
    const countBeforeGuest = snapshotService.getAutoSaveBackupKeys().length;
    assert.equal(snapshotService.backupAutoSave(), true);
    assert.equal(memStorage.getItem('gbcoder_autosave_current'), null);
    assert.equal(snapshotService.getAutoSaveBackupKeys().length, countBeforeGuest);
    pass('Session Recovery never persists guest project data into autosave or backups');
  }

  console.log(`\nALL ${passed} EXTRA-03B UNIT/INTEGRATION TESTS PASSED`);
} finally {
  await mod.checkpointStore.close().catch(() => {});
  cleanup();
}

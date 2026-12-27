/**
 * Phase 11B-FOLLOWUP Unit & Security Tests: Actual Project Storage Inspection
 * (Issue #69 / F-P11B-02 handoff scope).
 *
 * Uses fake-indexeddb and synthetic in-memory localStorage (where
 * localStorage.clear() throws) to verify:
 * - Explicit allowlist of 7 permitted project-storage scopes (project-files read-only).
 * - Service-boundary ownership enforcement (mismatched expectedProjectId, empty ID,
 *   and guest-* session IDs rejected across inspect/export/clear).
 * - Real record inspection across checkpoints (with protected lock), audit-history,
 *   ai-operations, external-libraries, workspace-tab-state, lab-persisted, project-files
 *   (sensitive .env path masked).
 * - Selected-record export: schemaVersion 1, includes only selected permitted records,
 *   excludes unselected, protected, and secret-flagged records (detectPotentialSecrets).
 * - Confirmed scoped clearing: removes only selected records, verifies post-mutation
 *   persistence, preserves unselected records and STORAGE-B byte/record intact, reports
 *   partial/missing failures honestly.
 * - Stale/aborted AbortSignal rejection and corrupt storage resilience.
 *
 * Run with: node scripts/phase11b-actual-storage-tests.mjs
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

class MemoryStorage {
  constructor() {
    this.map = new Map();
  }
  get length() {
    return this.map.size;
  }
  key(i) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(k) {
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    this.map.set(String(k), String(v));
  }
  removeItem(k) {
    this.map.delete(String(k));
  }
  clear() {
    throw new Error('localStorage.clear() MUST NEVER be called by Actual Project Storage!');
  }
}

const memLocal = new MemoryStorage();
const memSession = new MemoryStorage();
globalThis.localStorage = memLocal;
globalThis.sessionStorage = memSession;
globalThis.window = {
  localStorage: memLocal,
  sessionStorage: memSession,
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};

// Seed unrelated app storage to prove scoped operations never touch it.
memLocal.setItem('gbcoder_theme', 'dark');
memLocal.setItem('gb-coder-unrelated-user-key', 'KEEP_ME_UNTOUCHED');
memLocal.setItem('gb_coder_supabase_session', 'fake-session-token-must-never-leak');

async function bundleAndImport(entryRelPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-p11b-actual-'));
  const outfile = path.join(tmpDir, 'bundle.mjs');
  await esbuild.build({
    entryPoints: [path.resolve(entryRelPath)],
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

let passed = 0;
let failed = 0;
const tmpDirs = [];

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

console.log('\nPhase 11B-FOLLOWUP: Actual Project Storage Unit Tests\n');

const bundles = await Promise.all([
  bundleAndImport('src/services/storageLab/actualProjectStorageService.ts'),
  bundleAndImport('src/services/storageLab/storageStateLabStore.ts'),
  bundleAndImport('src/services/projects/projectDatabase.ts'),
  bundleAndImport('src/services/checkpoints/checkpointStore.ts'),
  bundleAndImport('src/services/audit/auditHistoryStore.ts'),
  bundleAndImport('src/services/ai/aiOperationHistoryStore.ts'),
  bundleAndImport('src/services/workspace/multiProjectWorkspaceStore.ts'),
]);

for (const b of bundles) tmpDirs.push(b.tmpDir);

const [actual, lab, db, cpMod, audit, ai, ws] = bundles.map((b) => b.mod);
const { checkpointStore } = cpMod;

try {
  // Seed STORAGE-A and STORAGE-B with real domain-service records.
  const projA = await db.createProject({
    name: 'STORAGE-A',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [
      { path: 'index.html', content: '<h1>Storage A</h1>', language: 'html' },
      { path: '.env.local', content: 'SECRET_API_VALUE=do-not-expose', language: 'plaintext' },
    ],
  });
  const projB = await db.createProject({
    name: 'STORAGE-B',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [
      { path: 'index.html', content: '<h1>Storage B</h1>', language: 'html' },
    ],
  });

  await db.updateProject(projA.id, {
    externalLibraries: [
      { id: 'lib-a-1', name: 'Lib A One', type: 'css', url: 'https://cdn.example.com/a1.css' },
      { id: 'lib-a-2', name: 'Lib A Two', type: 'js', url: 'https://cdn.example.com/a2.js' },
    ],
  });
  await db.updateProject(projB.id, {
    externalLibraries: [
      { id: 'lib-b-1', name: 'Lib B Keep', type: 'css', url: 'https://cdn.example.com/b1.css' },
    ],
  });

  const cpA1 = (
    await checkpointStore.createCheckpoint({
      projectId: projA.id,
      name: 'A Checkpoint Normal',
      trigger: 'manual',
      files: [{ path: 'index.html', content: '<h1>A1</h1>', language: 'html' }],
      protected: false,
    })
  ).checkpoint;
  const cpAProtected = (
    await checkpointStore.createCheckpoint({
      projectId: projA.id,
      name: 'A Checkpoint Protected',
      trigger: 'manual',
      files: [{ path: 'index.html', content: '<h1>A Protected</h1>', language: 'html' }],
      protected: true,
    })
  ).checkpoint;
  const cpB1 = (
    await checkpointStore.createCheckpoint({
      projectId: projB.id,
      name: 'B Checkpoint Keep',
      trigger: 'manual',
      files: [{ path: 'index.html', content: '<h1>B1</h1>', language: 'html' }],
      protected: false,
    })
  ).checkpoint;

  const auditA1 = {
    runId: 'audit-a-1',
    projectId: projA.id,
    projectName: 'STORAGE-A',
    timestamp: Date.now() - 2000,
    categories: ['accessibility', 'html'],
    mode: 'source-only',
    viewport: { label: 'Desktop 1366', width: 1366, height: 768 },
    findings: [
      {
        id: 'f1',
        ruleId: 'img-alt',
        category: 'accessibility',
        severity: 'warning',
        classification: 'heuristic',
        title: 'Missing alt',
        explanation: 'img needs alt',
        evidence: '<img src="a.png">',
        recommendation: 'Add alt',
        projectId: projA.id,
        runId: 'audit-a-1',
      },
    ],
    metrics: [],
    unavailableNotes: [],
    manualReviewCount: 0,
  };
  const auditA2 = {
    runId: 'audit-a-2',
    projectId: projA.id,
    projectName: 'STORAGE-A',
    timestamp: Date.now() - 1000,
    categories: ['seo'],
    mode: 'source-only',
    viewport: { label: 'Mobile 390', width: 390, height: 844 },
    findings: [],
    metrics: [],
    unavailableNotes: [],
    manualReviewCount: 0,
  };
  const auditB1 = {
    runId: 'audit-b-1',
    projectId: projB.id,
    projectName: 'STORAGE-B',
    timestamp: Date.now(),
    categories: ['html'],
    mode: 'source-only',
    viewport: { label: 'Desktop B', width: 1366, height: 768 },
    findings: [],
    metrics: [],
    unavailableNotes: [],
    manualReviewCount: 0,
  };
  assert.equal(audit.saveProjectAuditRun(auditA1).ok, true);
  assert.equal(audit.saveProjectAuditRun(auditA2).ok, true);
  assert.equal(audit.saveProjectAuditRun(auditB1).ok, true);

  const aiA1 = { id: 'aiop-a-1', projectId: projA.id, operationType: 'assist_ask', status: 'completed', providerName: 'LocalMock', modelId: 'mock-1', summary: 'Inspect A1' };
  const aiA2 = { id: 'aiop-a-2', projectId: projA.id, operationType: 'assist_code', status: 'completed', providerName: 'LocalMock', modelId: 'mock-1', summary: 'Explain A2' };
  const aiB1 = { id: 'aiop-b-1', projectId: projB.id, operationType: 'assist_ask', status: 'completed', providerName: 'LocalMock', modelId: 'mock-b', summary: 'Keep B1' };
  assert.equal(ai.recordAiOperation(aiA1).ok, true);
  assert.equal(ai.recordAiOperation(aiA2).ok, true);
  assert.equal(ai.recordAiOperation(aiB1).ok, true);

  assert.equal(
    ws.writeProjectTabViewState(projA.id, {
      openPaths: ['index.html', 'styles.css'],
      activePath: 'index.html',
    }).ok,
    true,
  );
  assert.equal(
    ws.writeProjectTabViewState(projB.id, {
      openPaths: ['index.html'],
      activePath: 'index.html',
    }).ok,
    true,
  );

  const labAddA1 = lab.addLabEntry(projA.id, 'localStorage', { key: 'themePref', value: 'compact', format: 'text' });
  const labAddASecret = lab.addLabEntry(projA.id, 'localStorage', {
    key: 'accidentalToken',
    value: 'sk-1234567890abcdefghij123456',
    format: 'text',
  });
  const labAddACookie = lab.addLabEntry(projA.id, 'cookies', {
    key: 'sessionHint',
    value: 'demo',
    format: 'text',
    cookiePersistent: true,
    cookiePath: '/',
  });
  const labAddB = lab.addLabEntry(projB.id, 'localStorage', { key: 'bOnlyKey', value: 'keep-b', format: 'text' });
  assert.equal(labAddA1.ok, true);
  assert.equal(labAddASecret.ok, true);
  assert.equal(labAddACookie.ok, true);
  assert.equal(labAddB.ok, true);

  await test('ACTUAL-U1: Allowlist exposes 7 real scopes; project-files protected read-only; guestSupported=false', () => {
    assert.equal(actual.ACTUAL_STORAGE_SCOPES.length, 7);
    for (const s of actual.ACTUAL_STORAGE_SCOPES) {
      assert.equal(s.guestSupported, false);
      assert.equal(s.offlineAvailable, true);
      assert.ok(s.backend === 'IndexedDB' || s.backend === 'localStorage');
    }
    const pf = actual.getActualStorageScope('project-files');
    assert.ok(pf);
    assert.equal(pf.protectedScope, true);
    assert.equal(pf.exportable, false);
    assert.equal(pf.clearable, false);
    assert.equal(actual.getActualStorageScope('unknown-scope'), null);
  });

  await test('ACTUAL-U2: Ownership enforcement rejects empty ID, guest-* ID, and mismatched expectedProjectId', async () => {
    const empty = await actual.inspectActualProjectStorage('', 'checkpoints');
    assert.equal(empty.ok, false);

    const guestRes = await actual.inspectActualProjectStorage('guest-proj-12345', 'checkpoints');
    assert.equal(guestRes.ok, false);
    assert.match(guestRes.error || '', /guest/i);

    const guestExport = await actual.exportSelectedActualRecords({
      projectId: 'guest-proj-12345',
      projectName: 'Guest',
      scopeId: 'checkpoints',
      selectedIds: ['x'],
    });
    assert.equal(guestExport.ok, false);

    const guestClear = await actual.clearSelectedActualRecords({
      projectId: 'guest-proj-12345',
      scopeId: 'checkpoints',
      selectedIds: ['x'],
    });
    assert.equal(guestClear.ok, false);

    const mismatchInspect = await actual.inspectActualProjectStorage(projA.id, 'checkpoints', {
      expectedProjectId: projB.id,
    });
    assert.equal(mismatchInspect.ok, false);
    assert.match(mismatchInspect.error || '', /mismatch/i);

    const mismatchExport = await actual.exportSelectedActualRecords({
      projectId: projA.id,
      projectName: 'STORAGE-A',
      scopeId: 'audit-history',
      selectedIds: [auditA1.runId],
      expectedProjectId: projB.id,
    });
    assert.equal(mismatchExport.ok, false);

    const mismatchClear = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'audit-history',
      selectedIds: [auditA1.runId],
      expectedProjectId: projB.id,
    });
    assert.equal(mismatchClear.ok, false);
  });

  await test('ACTUAL-U3: Inspect real records per project across all 7 scopes without cross-project leakage', async () => {
    const cpRes = await actual.inspectActualProjectStorage(projA.id, 'checkpoints');
    assert.equal(cpRes.ok, true);
    assert.deepEqual(
      cpRes.records.map((r) => r.recordId).sort(),
      [cpA1.id, cpAProtected.id].sort(),
    );
    const protRow = cpRes.records.find((r) => r.recordId === cpAProtected.id);
    assert.equal(protRow.protected, true);
    assert.equal(protRow.exportable, false);
    assert.equal(protRow.clearable, false);

    const auditRes = await actual.inspectActualProjectStorage(projA.id, 'audit-history');
    assert.equal(auditRes.ok, true);
    assert.equal(auditRes.records.length, 2);
    assert.ok(auditRes.records.every((r) => r.recordId !== auditB1.runId));

    const aiRes = await actual.inspectActualProjectStorage(projA.id, 'ai-operations');
    assert.equal(aiRes.ok, true);
    assert.equal(aiRes.records.length, 2);
    assert.ok(aiRes.records.every((r) => r.recordId !== aiB1.id));

    const libRes = await actual.inspectActualProjectStorage(projA.id, 'external-libraries');
    assert.equal(libRes.ok, true);
    assert.deepEqual(libRes.records.map((r) => r.recordId).sort(), ['lib-a-1', 'lib-a-2']);

    const tabRes = await actual.inspectActualProjectStorage(projA.id, 'workspace-tab-state');
    assert.equal(tabRes.ok, true);
    assert.equal(tabRes.records.length, 1);
    assert.equal(tabRes.records[0].recordId, 'tab-layout');

    const labRes = await actual.inspectActualProjectStorage(projA.id, 'lab-persisted');
    assert.equal(labRes.ok, true);
    assert.equal(labRes.records.length, 3);
    const secretRow = labRes.records.find((r) => r.recordId === 'localStorage:accidentalToken');
    assert.ok(secretRow);
    assert.equal(secretRow.sensitive, true);
    assert.equal(secretRow.exportable, false);
    assert.equal(secretRow.clearable, true);
    assert.ok(!secretRow.summary.includes('sk-1234567890'));
    assert.ok(labRes.records.every((r) => r.recordId !== 'localStorage:bOnlyKey'));

    const fileRes = await actual.inspectActualProjectStorage(projA.id, 'project-files');
    assert.equal(fileRes.ok, true);
    assert.equal(fileRes.records.length, 2);
    const envRow = fileRes.records.find((r) => r.recordId === '.env.local');
    assert.ok(envRow);
    assert.equal(envRow.sensitive, true);
    assert.equal(envRow.protected, true);
    assert.equal(envRow.exportable, false);
    assert.equal(envRow.clearable, false);
    assert.ok(!JSON.stringify(envRow).includes('do-not-expose'));
  });

  await test('ACTUAL-U4: Selected-record export outputs schemaVersion 1 and excludes unselected, protected, and secret records', async () => {
    const exp = await actual.exportSelectedActualRecords({
      projectId: projA.id,
      projectName: 'STORAGE-A',
      scopeId: 'lab-persisted',
      selectedIds: ['localStorage:themePref', 'localStorage:accidentalToken', 'localStorage:bOnlyKey'],
    });
    assert.equal(exp.ok, true);
    assert.equal(exp.exportedCount, 1);
    assert.deepEqual(exp.excludedIds.sort(), ['localStorage:accidentalToken', 'localStorage:bOnlyKey']);
    assert.ok(exp.filename.startsWith('gb-coder-storage-storage-a-lab-persisted'));
    const parsed = JSON.parse(exp.json);
    assert.equal(parsed.schemaVersion, 1);
    assert.equal(parsed.mode, 'actual-project-storage');
    assert.equal(parsed.projectId, projA.id);
    assert.equal(parsed.recordCount, 1);
    assert.equal(parsed.records[0].recordId, 'localStorage:themePref');
    assert.ok(!exp.json.includes('sk-1234567890'));
    assert.ok(!exp.json.includes('fake-session-token'));
    assert.ok(!exp.json.includes('keep-b'));

    const expProtScope = await actual.exportSelectedActualRecords({
      projectId: projA.id,
      projectName: 'STORAGE-A',
      scopeId: 'project-files',
      selectedIds: ['index.html'],
    });
    assert.equal(expProtScope.ok, false);

    const expProtCp = await actual.exportSelectedActualRecords({
      projectId: projA.id,
      projectName: 'STORAGE-A',
      scopeId: 'checkpoints',
      selectedIds: [cpAProtected.id],
    });
    assert.equal(expProtCp.ok, false);
  });

  await test('ACTUAL-U5: Scoped clearing removes only authorized selection and verifies post-mutation persistence', async () => {
    // Attempt clearing protected project-files -> rejected
    const clearPf = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'project-files',
      selectedIds: ['index.html'],
    });
    assert.equal(clearPf.ok, false);

    // Partial test: request normal checkpoint + protected checkpoint + STORAGE-B checkpoint
    const clearCp = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'checkpoints',
      selectedIds: [cpA1.id, cpAProtected.id, cpB1.id],
    });
    assert.equal(clearCp.ok, false);
    assert.equal(clearCp.partial, true);
    assert.deepEqual(clearCp.removedIds, [cpA1.id]);
    assert.deepEqual(clearCp.failedIds.sort(), [cpAProtected.id, cpB1.id].sort());

    // Confirm protected checkpoint in A and checkpoint in B still persisted
    const cpAAfter = await checkpointStore.listCheckpoints(projA.id);
    assert.deepEqual(cpAAfter.map((c) => c.id), [cpAProtected.id]);
    const cpBAfter = await checkpointStore.listCheckpoints(projB.id);
    assert.deepEqual(cpBAfter.map((c) => c.id), [cpB1.id]);

    // Clear 1 of 2 AI operations
    const clearAi = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'ai-operations',
      selectedIds: [aiA1.id],
    });
    assert.equal(clearAi.ok, true);
    assert.deepEqual(clearAi.removedIds, [aiA1.id]);
    assert.equal(clearAi.remainingCount, 1);
    assert.deepEqual(ai.loadAiOperationHistory(projA.id).records.map((r) => r.id), [aiA2.id]);
    assert.deepEqual(ai.loadAiOperationHistory(projB.id).records.map((r) => r.id), [aiB1.id]);

    // Clear 1 of 2 audit runs
    const clearAudit = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'audit-history',
      selectedIds: [auditA1.runId],
    });
    assert.equal(clearAudit.ok, true);
    assert.equal(clearAudit.remainingCount, 1);
    assert.deepEqual(audit.listProjectAuditHistory(projA.id).map((r) => r.runId), [auditA2.runId]);
    assert.deepEqual(audit.listProjectAuditHistory(projB.id).map((r) => r.runId), [auditB1.runId]);

    // Clear 1 of 2 external libraries
    const clearLib = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'external-libraries',
      selectedIds: ['lib-a-1'],
    });
    assert.equal(clearLib.ok, true);
    assert.equal(clearLib.remainingCount, 1);
    const projAAfterLib = await db.getProject(projA.id);
    const projBAfterLib = await db.getProject(projB.id);
    assert.deepEqual(projAAfterLib.externalLibraries.map((l) => l.id), ['lib-a-2']);
    assert.deepEqual(projBAfterLib.externalLibraries.map((l) => l.id), ['lib-b-1']);

    // Clear persisted lab secret entry; verify non-secret entry and STORAGE-B lab remain intact
    const clearLab = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'lab-persisted',
      selectedIds: ['localStorage:accidentalToken'],
    });
    assert.equal(clearLab.ok, true);
    assert.equal(clearLab.remainingCount, 2);
    assert.equal(lab.listLabEntries(projB.id, 'localStorage').entries[0].key, 'bOnlyKey');

    // Clear workspace tab state for A; verify B intact
    const clearTab = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'workspace-tab-state',
      selectedIds: ['tab-layout'],
    });
    assert.equal(clearTab.ok, true);
    assert.equal(ws.readProjectTabViewState(projA.id), null);
    assert.deepEqual(ws.readProjectTabViewState(projB.id).openPaths, ['index.html']);

    // Unrelated keys remain untouched
    assert.equal(memLocal.getItem('gbcoder_theme'), 'dark');
    assert.equal(memLocal.getItem('gb-coder-unrelated-user-key'), 'KEEP_ME_UNTOUCHED');
    assert.equal(memLocal.getItem('gb_coder_supabase_session'), 'fake-session-token-must-never-leak');
  });

  await test('ACTUAL-U6: Aborted AbortSignal returns stale=true without throwing', async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await actual.inspectActualProjectStorage(projA.id, 'checkpoints', {
      signal: controller.signal,
    });
    assert.equal(res.ok, false);
    assert.equal(res.stale, true);
    assert.deepEqual(res.records, []);
  });

  await test('ACTUAL-U7: Corrupt localStorage JSON handled safely without crashing', async () => {
    const origAudit = memLocal.getItem('gb-coder-audit-history-v1');
    memLocal.setItem('gb-coder-audit-history-v1', '{not valid json!!!');
    const res = await actual.inspectActualProjectStorage(projA.id, 'audit-history');
    assert.equal(res.ok, true);
    assert.deepEqual(res.records, []);
    if (origAudit !== null) memLocal.setItem('gb-coder-audit-history-v1', origAudit);
    else memLocal.removeItem('gb-coder-audit-history-v1');
  });

  await test('ACTUAL-U8: Invalid / missing record clear reports failure honestly without mutating state', async () => {
    const res = await actual.clearSelectedActualRecords({
      projectId: projA.id,
      scopeId: 'audit-history',
      selectedIds: ['nonexistent-id-xyz'],
    });
    assert.equal(res.ok, false);
    assert.equal(res.removedIds.length, 0);
    assert.deepEqual(res.failedIds, ['nonexistent-id-xyz']);
    assert.equal(audit.listProjectAuditHistory(projA.id).length, 1);
  });
} finally {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

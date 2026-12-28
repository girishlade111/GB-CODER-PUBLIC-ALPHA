/**
 * Permanent Regression Suite: EXTRA-03A
 * - EX03A-01: LivePreviewChannel originVerified + preview_sync_request provenance rules
 * - EX03A-02: WebContainer / DevServerManager child exit(1) transitions to error, ignores stale/cancelled exits, clears on retry
 * - EX03A-03: Structural cross-tab persistence (create/rename/delete/restore/missing project)
 *
 * Usage: node scripts/extra03a-closure-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-extra03a-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      'export { livePreviewChannel } from ' + JSON.stringify(path.resolve('src/services/preview/livePreviewChannel.ts')) + ';',
      'export { evaluatePreviewProvenance, getPreviewIframeAttributes } from ' + JSON.stringify(path.resolve('src/services/webcontainer/previewProvenance.ts')) + ';',
      'export { webcontainerService } from ' + JSON.stringify(path.resolve('src/services/webcontainer/webcontainerService.ts')) + ';',
      'export { devServerManager } from ' + JSON.stringify(path.resolve('src/services/webcontainer/devServerManager.ts')) + ';',
      'export * as projectDb from ' + JSON.stringify(path.resolve('src/services/projects/projectDatabase.ts')) + ';',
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

async function externalPutFile(projectId, filePath, content, language = 'javascript') {
  await new Promise((resolve, reject) => {
    const req = indexedDB.open('gb-coder-projects-db', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['projectFiles'], 'readwrite');
      tx.objectStore('projectFiles').put({ projectId, path: filePath, content, language });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

let passed = 0;
const pass = (msg) => {
  passed += 1;
  console.log(`  PASS  ${msg}`);
};

const { mod, cleanup } = await loadModules();
try {
  const {
    livePreviewChannel,
    evaluatePreviewProvenance,
    getPreviewIframeAttributes,
    webcontainerService,
    devServerManager,
    projectDb,
  } = mod;

  // --- EX03A-01: Provenance fail-closed vs verified isolated WebContainer origin ---
  {
    const wcUrl = 'https://abc123--5173--xyz.local-corp.webcontainer-api.io';
    const unverifiedProv = evaluatePreviewProvenance(wcUrl, [], 'https://code.ladestack.in');
    assert.equal(unverifiedProv.allowed, false);
    const blockedAttrs = getPreviewIframeAttributes(unverifiedProv);
    assert.equal(blockedAttrs.sandbox, 'allow-scripts', 'Unverified URL must stay strictly sandboxed');

    const verifiedProv = evaluatePreviewProvenance(wcUrl, [wcUrl], 'https://code.ladestack.in');
    assert.equal(verifiedProv.allowed, true);
    assert.equal(verifiedProv.requiresUnsandboxedServiceWorker, true);
    const wcAttrs = getPreviewIframeAttributes(verifiedProv);
    assert.equal(wcAttrs.allow, 'cross-origin-isolated');
    assert.equal(wcAttrs.sandbox, undefined);

    // Self-origin and arbitrary host always fail closed even if listed in registeredOrigins
    assert.equal(evaluatePreviewProvenance('https://code.ladestack.in/foo', ['https://code.ladestack.in'], 'https://code.ladestack.in').allowed, false);
    assert.equal(evaluatePreviewProvenance('https://evil.example/app', ['https://evil.example'], 'https://code.ladestack.in').allowed, false);

    // broadcastDevServer carries originVerified flag; requestPreviewSync does not clobber currentState
    let received = null;
    const unsub = livePreviewChannel.subscribe((p) => { received = p; });
    livePreviewChannel.broadcastDevServer(wcUrl, 5173, 'Port 5173', {
      projectId: 'proj-prov-1',
      sessionEpoch: 2,
      originVerified: true,
    });
    assert.equal(received?.type, 'dev_server');
    assert.equal(received?.originVerified, true);
    livePreviewChannel.requestPreviewSync('proj-prov-1');
    assert.equal(livePreviewChannel.getCurrentState()?.type, 'dev_server', 'requestPreviewSync must not overwrite currentState');
    unsub();
    pass('EX03A-01: Preview provenance fails closed on unverified URLs and propagates originVerified safely');
  }

  // --- EX03A-02: Child process exit(1) status transition, stale guard, cancel safety, retry reset ---
  {
    webcontainerService.attachProject('proj-exit-test');
    const epoch = webcontainerService.getSessionEpoch();
    webcontainerService.setDevServerStarting(true, epoch, 'proj-exit-test');
    devServerManager.updateState({
      status: 'starting',
      projectId: 'proj-exit-test',
      sessionEpoch: epoch,
      serverUrl: null,
      serverPort: null,
      error: null,
    });

    // Stale project / stale epoch exits must be rejected
    assert.equal(devServerManager.handleProcessExit(1, 'stale project', 'other-proj', epoch), false);
    assert.equal(devServerManager.handleProcessExit(1, 'stale epoch', 'proj-exit-test', epoch + 99), false);
    assert.equal(webcontainerService.getState().startupStage, 'starting_server');

    // Real exit(1) for active project/epoch transitions cleanly to error and clears serverUrl
    assert.equal(devServerManager.handleProcessExit(1, 'Dev server exited with code 1.', 'proj-exit-test', epoch), true);
    const wcErr = webcontainerService.getState();
    assert.equal(wcErr.status, 'error');
    assert.equal(wcErr.startupStage, 'error');
    assert.equal(wcErr.serverUrl, null);
    assert.equal(wcErr.runtimeError?.details, 'Exit code: 1');
    assert.equal(devServerManager.getState().status, 'error');

    // Intentional stop/cancellation must NOT be misclassified as a crash
    devServerManager.updateState({ status: 'stopping' });
    assert.equal(devServerManager.handleProcessExit(130, 'SIGINT', 'proj-exit-test', epoch), false);
    assert.equal(devServerManager.getState().status, 'stopping');

    // Retry resets failure state cleanly
    webcontainerService.setDevServerStarting(true, epoch, 'proj-exit-test');
    const wcRetry = webcontainerService.getState();
    assert.equal(wcRetry.startupStage, 'starting_server');
    assert.equal(wcRetry.error, null);
    assert.equal(wcRetry.runtimeError, null);
    webcontainerService.detachProject('proj-exit-test');
    pass('EX03A-02: Child exit(1) transitions to error, guards stale/cancelled exits, and clears on retry');
  }

  // --- EX03A-03: Structural cross-tab persistence matrix ---
  {
    const proj = await projectDb.createProject({
      name: 'EX03A Structural',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [
        { path: 'a.js', content: 'A0', language: 'javascript' },
        { path: 'b.js', content: 'B0', language: 'javascript' },
      ],
    });
    assert.ok(proj);
    const baseSnap = projectDb.snapshotOf([
      { path: 'a.js', content: 'A0', language: 'javascript' },
      { path: 'b.js', content: 'B0', language: 'javascript' },
    ]);

    // External Tab A modifies a.js -> A1_EXT
    await externalPutFile(proj.id, 'a.js', 'A1_EXT');

    // 1. Tab B creates unrelated new.js from stale baseSnap -> BOTH preserved
    const createRes = await projectDb.saveProjectFiles(
      proj.id,
      [
        { path: 'a.js', content: 'A0', language: 'javascript' },
        { path: 'b.js', content: 'B0', language: 'javascript' },
        { path: 'new.js', content: 'NEW_B', language: 'javascript' },
      ],
      baseSnap,
    );
    assert.equal(createRes.persisted, true);
    let back = await projectDb.readProjectFiles(proj.id);
    assert.equal(back.find((f) => f.path === 'a.js')?.content, 'A1_EXT');
    assert.equal(back.find((f) => f.path === 'new.js')?.content, 'NEW_B');
    assert.equal((await projectDb.getProject(proj.id))?.fileCount, 3);

    // 2. Tab B deletes a.js from stale baseSnap -> CONFLICT (a.js preserved!)
    const delConflict = await projectDb.saveProjectFiles(
      proj.id,
      [
        { path: 'b.js', content: 'B0', language: 'javascript' },
        { path: 'new.js', content: 'NEW_B', language: 'javascript' },
      ],
      baseSnap,
    );
    assert.equal(delConflict.persisted, false);
    assert.deepEqual(delConflict.conflicts, ['a.js']);
    back = await projectDb.readProjectFiles(proj.id);
    assert.equal(back.find((f) => f.path === 'a.js')?.content, 'A1_EXT');

    // 3. Tab B renames unrelated b.js -> b2.js from stale baseSnap -> BOTH preserved
    const renameOk = await projectDb.saveProjectFiles(
      proj.id,
      [
        { path: 'a.js', content: 'A0', language: 'javascript' },
        { path: 'b2.js', content: 'B0', language: 'javascript' },
        { path: 'new.js', content: 'NEW_B', language: 'javascript' },
      ],
      baseSnap,
    );
    assert.equal(renameOk.persisted, true);
    back = await projectDb.readProjectFiles(proj.id);
    assert.equal(back.find((f) => f.path === 'a.js')?.content, 'A1_EXT');
    assert.equal(back.find((f) => f.path === 'b.js'), undefined);
    assert.equal(back.find((f) => f.path === 'b2.js')?.content, 'B0');
    assert.equal((await projectDb.getProject(proj.id))?.fileCount, 3);

    // 4. Stale checkpoint restore attempting to revert a.js -> CONFLICT
    const restoreConflict = await projectDb.saveProjectFiles(
      proj.id,
      [
        { path: 'a.js', content: 'A_OLD_CHECKPOINT', language: 'javascript' },
        { path: 'b2.js', content: 'B0', language: 'javascript' },
      ],
      baseSnap,
    );
    assert.equal(restoreConflict.persisted, false);
    assert.ok(restoreConflict.conflicts?.includes('a.js'));

    // 5. External project deletion -> stale structural save returns projectMissing: true, 0 orphans
    await projectDb.deleteProject(proj.id);
    const missingRes = await projectDb.saveProjectFiles(
      proj.id,
      [{ path: 'ghost.js', content: 'GHOST', language: 'javascript' }],
      renameOk.snapshot,
    );
    assert.equal(missingRes.persisted, false);
    assert.equal(missingRes.projectMissing, true);
    assert.equal((await projectDb.readProjectFiles(proj.id)).length, 0);
    pass('EX03A-03: Structural cross-tab create/rename/delete/restore/missing guards hold atomically');
  }

  console.log(`\nEXTRA-03A CLOSURE SUMMARY: ${passed} passed, 0 failed`);
} finally {
  cleanup();
}

/**
 * FT-01 Permanent Carryover & Core Platform Regression Suite
 *
 * Covers:
 * 1. crossTabLock fallback when navigator.locks is unavailable (graceful degradation).
 * 2. testRunner.ts generated .test.mjs explicit node:vm trust boundary notice.
 * 3. Patch Studio multi-file apply conflict + atomic saveProjectFiles baseline protection
 *    (interrupted/conflicting multi-file write preserves previous IndexedDB data).
 * 4. Unicode filename policy on Patch Studio target paths (allows Unicode, blocks traversal/abs).
 * 5. Debug Lab pre-aborted run short-circuit & cancelled status isolation.
 * 6. Cloud project service missing Supabase config & CloudSyncConflictError contract.
 * 7. External Library validation HTTPS-only / control-char / credential guards (GB-QA-021).
 *
 * Usage: node scripts/ft01-carryover-tests.mjs
 */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadModules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-ft01-'));
  const entry = path.join(dir, 'entry.ts');
  fs.writeFileSync(
    entry,
    [
      `export * as xlock from ${JSON.stringify(path.resolve('src/services/database/crossTabLock.ts'))};`,
      `export * as testRunner from ${JSON.stringify(path.resolve('src/services/debugLab/testRunner.ts'))};`,
      `export * as patchStudio from ${JSON.stringify(path.resolve('src/services/projectTools/patchStudio.ts'))};`,
      `export * as projDb from ${JSON.stringify(path.resolve('src/services/projects/projectDatabase.ts'))};`,
      `export * as cloudDb from ${JSON.stringify(path.resolve('src/services/projects/cloudProjectService.ts'))};`,
      `export * as extLib from ${JSON.stringify(path.resolve('src/services/externalLibraryValidation.ts'))};`,
      `export * as detRunner from ${JSON.stringify(path.resolve('src/services/debugLab/deterministicRunner.ts'))};`,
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

const { mod, cleanup } = await loadModules();
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

try {
  await test('FT01-01: crossTabLock degrades gracefully when navigator.locks is unavailable', async () => {
    const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
      writable: true,
    });
    try {
      const lease = await mod.xlock.acquireDatabaseCrossTabLock('p-fallback', 'db-fallback');
      assert.equal(lease.acquired, true);
      assert.equal(lease.mechanism, 'unavailable');
      lease.release();
    } finally {
      if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    }
  });

  await test('FT01-02: generated Node test includes explicit node:vm trust boundary warning', () => {
    const src = mod.testRunner.buildStandaloneNodeTestSource({
      id: 't1',
      name: 'Sample',
      entryFile: 'app.js',
      sourceContentHash: '00000000',
      inputText: '{}',
      inputFormat: 'json',
      assertions: [{ id: 'a1', kind: 'exit-code', expected: '0' }],
      createdAt: Date.now(),
    });
    assert.match(src, /node:vm is NOT a security boundary/i);
    assert.match(src, /trusted code/i);
  });

  await test('FT01-03: interrupted multi-file Patch Studio apply preserves previous IndexedDB files on conflict', async () => {
    const origFiles = [
      { path: 'a.js', content: 'const a = 1;\n', language: 'javascript' },
      { path: 'b.js', content: 'const b = 1;\n', language: 'javascript' },
    ];
    const proj = await mod.projDb.createProject({
      name: 'Patch Conflict Project',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: origFiles,
    });
    assert.ok(proj && proj.id);
    const baseline = mod.patchStudio.computePatchBaseline(origFiles);

    // Simulate an EXTERNAL tab updating b.js directly in IndexedDB (bypassing this tab's lastCommittedByThisTab map).
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projectFiles'], 'readwrite');
        tx.objectStore('projectFiles').put({
          projectId: proj.id,
          path: 'b.js',
          content: 'const b = 999; // external tab edit\n',
          language: 'javascript',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    const diffText = [
      '--- a/a.js',
      '+++ b/a.js',
      '@@ -1 +1 @@',
      '-const a = 1;',
      '+const a = 2;',
      '--- a/b.js',
      '+++ b/b.js',
      '@@ -1 +1 @@',
      '-const b = 1;',
      '+const b = 2;',
    ].join('\n');
    const parsed = mod.patchStudio.parseUnifiedDiff(diffText);
    assert.equal(parsed.ok, true);
    const hunkIds = new Set(parsed.files.flatMap((f) => f.hunks.map((h) => h.id)));
    const applied = mod.patchStudio.evaluateAndApplyPatch({ persistedFiles: origFiles, parsedFiles: parsed.files, selectedHunkIds: hunkIds });
    assert.equal(applied.ok, true);

    const nextFiles = origFiles.map((f) =>
      applied.updatedFiles[f.path] !== undefined ? { ...f, content: applied.updatedFiles[f.path] } : f,
    );
    const saveRes = await mod.projDb.saveProjectFiles(proj.id, nextFiles, baseline);
    assert.equal(saveRes.persisted, false, 'Stale baseline multi-file patch commit MUST be blocked');
    const after = await mod.projDb.readProjectFiles(proj.id);
    assert.equal(after.find((f) => f.path === 'a.js').content, 'const a = 1;\n', 'a.js must stay untouched on atomic conflict');
    assert.equal(after.find((f) => f.path === 'b.js').content, 'const b = 999; // external tab edit\n', 'b.js external edit must survive');
  });

  await test('FT01-04: Unicode filenames allowed safely while traversal/absolute paths rejected', () => {
    assert.equal(mod.patchStudio.isSafePatchTargetPath('src/नमस्ते.js').ok, true);
    assert.equal(mod.patchStudio.isSafePatchTargetPath('src/日本語.ts').ok, true);
    assert.equal(mod.patchStudio.isSafePatchTargetPath('../escape.js').ok, false);
    assert.equal(mod.patchStudio.isSafePatchTargetPath('/etc/passwd').ok, false);
    assert.equal(mod.patchStudio.isSafePatchTargetPath('C:\\windows\\win.ini').ok, false);
  });

  await test('FT01-05: pre-aborted AbortSignal short-circuits isolated JS sandbox immediately', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const res = await mod.detRunner.runInIsolatedJsSandbox({
      code: 'console.log("SHOULD_NOT_RUN");',
      inputText: '{}',
      inputFormat: 'json',
      signal: ctrl.signal,
    });
    assert.equal(res.ok, false);
    assert.equal(res.cancelled, true);
    assert.equal(res.exitCode, 130);
    assert.equal(res.stdout, '');
  });

  await test('FT01-06: CloudProjectService handles missing Supabase config & conflict error cleanly', async () => {
    const list = await mod.cloudDb.listCloudProjects();
    assert.deepEqual(list, []);
    const err = new mod.cloudDb.CloudSyncConflictError(5, 3);
    assert.equal(err.currentRevision, 5);
    assert.equal(err.expectedRevision, 3);
    assert.match(err.message, /revision 5.*3/i);
  });

  await test('FT01-07: External Library validation enforces HTTPS-only, rejects creds/control chars (GB-QA-021)', () => {
    assert.equal(mod.extLib.validateExternalLibraryUrl('https://cdn.jsdelivr.net/npm/lib@1/index.js').ok, true);
    assert.equal(mod.extLib.validateExternalLibraryUrl('http://insecure.example/a.js').ok, false);
    assert.equal(mod.extLib.validateExternalLibraryUrl('javascript:alert(1)').ok, false);
    assert.equal(mod.extLib.validateExternalLibraryUrl('//protocol-relative.example/a.js').ok, false);
    assert.equal(mod.extLib.validateExternalLibraryUrl('https://user:pass@example.com/a.js').ok, false);
  });
} finally {
  cleanup();
}

console.log(`\nFT-01 CARRYOVER SUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

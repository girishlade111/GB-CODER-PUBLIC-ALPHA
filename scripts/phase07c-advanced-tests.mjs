/**
 * Phase 07C focused automated tests:
 * - Cross-project read-only search (grouping, scope, closed-project exclusion,
 *   dirty flag, sensitive-file exclusion, AbortSignal cancellation)
 * - Explicit cross-project file copy (text & binary, duplicate conflict,
 *   alternate name suggestion, traversal rejection, sensitive blocking,
 *   unsaved source working vs saved, stale preview detection, mandatory
 *   pre-overwrite checkpoint, exact destination verification)
 * - Project credential identifier listing (strictly scoped, no values leaked)
 * - Lazy ResourceScheduler import check in App.tsx (performance follow-up)
 *
 * Run with: node scripts/phase07c-advanced-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase07c-'));

async function bundleAndImport(entryFile, outName) {
  const outfile = join(outdir, outName);
  await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    external: ['monaco-editor', '@webcontainer/api'],
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + `?v=${Date.now()}-${Math.random()}`);
}

const searchMod = await bundleAndImport(
  'src/services/search/workspaceSearchService.ts',
  'workspaceSearchService.mjs',
);
const copyMod = await bundleAndImport(
  'src/services/workspace/crossProjectFileCopyService.ts',
  'crossProjectFileCopyService.mjs',
);
const dbMod = await bundleAndImport('src/services/projects/projectDatabase.ts', 'projectDatabase.mjs');
const cpMod = await bundleAndImport(
  'src/services/checkpoints/checkpointStore.ts',
  'checkpointStore.mjs',
);
const credMod = await bundleAndImport('src/services/credentialStore.ts', 'credentialStore.mjs');

test.after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

// A. Cross-project search
test('A1: searchAcrossOpenProjects groups matches by project, marks dirty, excludes sensitive files', () => {
  const targets = [
    {
      projectId: 'p-a',
      projectName: 'Alpha',
      dirtyPaths: ['index.html'],
      files: [
        { path: 'index.html', content: '<h1>SHARED_TOKEN in Alpha</h1>', language: 'html' },
        { path: '.env', content: 'API_KEY=SHARED_TOKEN_SECRET', language: 'shell' },
      ],
    },
    {
      projectId: 'p-b',
      projectName: 'Beta',
      dirtyPaths: [],
      files: [
        { path: 'index.html', content: '<h1>SHARED_TOKEN in Beta</h1>', language: 'html' },
        { path: 'credentials.json', content: '{"token":"SHARED_TOKEN"}', language: 'json' },
      ],
    },
  ];
  const res = searchMod.searchAcrossOpenProjects(targets, 'SHARED_TOKEN', {
    caseSensitive: true,
    wholeWord: false,
    useRegex: false,
  });
  assert.equal(res.canceled, false);
  assert.equal(res.error, null);
  assert.equal(res.groups.length, 2);
  assert.equal(res.groups[0].projectId, 'p-a');
  assert.equal(res.groups[0].files.length, 1);
  assert.equal(res.groups[0].files[0].isDirty, true);
  assert.equal(res.groups[1].projectId, 'p-b');
  assert.equal(res.groups[1].files.length, 1);
  assert.equal(res.groups[1].files[0].isDirty, false);
});

test('A2: searchAcrossOpenProjects honors AbortSignal cancellation and excludes closed projects', () => {
  const controller = new AbortController();
  controller.abort();
  const canceled = searchMod.searchAcrossOpenProjects(
    [{ projectId: 'p-a', projectName: 'Alpha', files: [{ path: 'a.js', content: 'foo', language: 'javascript' }] }],
    'foo',
    { caseSensitive: false, wholeWord: false, useRegex: false },
    controller.signal,
  );
  assert.equal(canceled.canceled, true);
  assert.equal(canceled.groups.length, 0);

  // When Project B is closed (omitted from targets), its files must not appear.
  const onlyA = searchMod.searchAcrossOpenProjects(
    [{ projectId: 'p-a', projectName: 'Alpha', files: [{ path: 'a.js', content: 'shared', language: 'javascript' }] }],
    'shared',
    { caseSensitive: false, wholeWord: false, useRegex: false },
  );
  assert.deepEqual(onlyA.groups.map((g) => g.projectId), ['p-a']);
});

// B. Explicit cross-project file copy
test('B1: copyFileAcrossProjects copies text & binary files, preserves source, blocks invalid/sensitive paths', async () => {
  const projA = await dbMod.createProject({
    name: 'Copy Source',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [
      { path: 'notes.txt', content: 'saved alpha note', language: 'plaintext' },
      { path: 'assets/logo.png', content: 'iVBORw0KGgo=', language: 'plaintext', encoding: 'base64' },
      { path: '.env', content: 'SECRET=SYNTH', language: 'shell' },
    ],
  });
  const projB = await dbMod.createProject({
    name: 'Copy Dest',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [{ path: 'existing.txt', content: 'old beta content', language: 'plaintext' }],
  });

  // Same project rejected
  const sameRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'notes.txt',
    destinationProjectId: projA.id,
    destinationPath: 'notes2.txt',
    sourceVersion: 'saved',
    allowOverwrite: false,
  });
  assert.equal(sameRes.ok, false);
  assert.equal(sameRes.errorCode, 'SAME_PROJECT');

  // Traversal rejected
  const travRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'notes.txt',
    destinationProjectId: projB.id,
    destinationPath: '../escape.txt',
    sourceVersion: 'saved',
    allowOverwrite: false,
  });
  assert.equal(travRes.ok, false);
  assert.equal(travRes.errorCode, 'INVALID_PATH');

  // Sensitive file rejected
  const envRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: '.env',
    destinationProjectId: projB.id,
    destinationPath: '.env',
    sourceVersion: 'saved',
    allowOverwrite: true,
  });
  assert.equal(envRes.ok, false);
  assert.equal(envRes.errorCode, 'SENSITIVE_FILE');

  // Copy working (unsaved) text content
  const workingRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'notes.txt',
    destinationProjectId: projB.id,
    destinationPath: 'copied-notes.txt',
    sourceVersion: 'working',
    workingSourceFile: { path: 'notes.txt', content: 'working alpha note', language: 'plaintext' },
    allowOverwrite: false,
    expectedSourceContent: 'working alpha note',
    expectedDestinationExisted: false,
  });
  assert.equal(workingRes.ok, true);
  const srcFilesAfter = await dbMod.readProjectFiles(projA.id);
  assert.equal(srcFilesAfter.find((f) => f.path === 'notes.txt')?.content, 'saved alpha note');
  const dstFilesAfter = await dbMod.readProjectFiles(projB.id);
  assert.equal(dstFilesAfter.find((f) => f.path === 'copied-notes.txt')?.content, 'working alpha note');

  // Copy binary asset preserving base64 encoding
  const binRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'assets/logo.png',
    destinationProjectId: projB.id,
    destinationPath: 'assets/logo.png',
    sourceVersion: 'saved',
    allowOverwrite: false,
  });
  assert.equal(binRes.ok, true);
  const dstBin = (await dbMod.readProjectFiles(projB.id)).find((f) => f.path === 'assets/logo.png');
  assert.equal(dstBin?.content, 'iVBORw0KGgo=');
  assert.equal(dstBin?.encoding, 'base64');

  // Conflict rejected without explicit overwrite
  const conflictRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'notes.txt',
    destinationProjectId: projB.id,
    destinationPath: 'existing.txt',
    sourceVersion: 'saved',
    allowOverwrite: false,
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.errorCode, 'CONFLICT_EXISTS');

  // Alternate filename helper
  assert.equal(
    copyMod.suggestAlternateCopyPath('existing.txt', ['existing.txt']),
    'existing-copy.txt',
  );

  // Stale preview detection
  const staleRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'notes.txt',
    destinationProjectId: projB.id,
    destinationPath: 'existing.txt',
    sourceVersion: 'saved',
    allowOverwrite: true,
    expectedDestinationExisted: true,
    expectedDestinationContent: 'different stale content',
  });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.errorCode, 'STALE_PREVIEW');

  // Approved overwrite creates mandatory recovery checkpoint BEFORE overwriting
  const overwriteRes = await copyMod.copyFileAcrossProjects({
    sourceProjectId: projA.id,
    sourcePath: 'notes.txt',
    destinationProjectId: projB.id,
    destinationPath: 'existing.txt',
    sourceVersion: 'saved',
    allowOverwrite: true,
    expectedDestinationExisted: true,
    expectedDestinationContent: 'old beta content',
  });
  assert.equal(overwriteRes.ok, true);
  assert.equal(overwriteRes.overwrote, true);
  assert.ok(overwriteRes.checkpointId);
  const cps = await cpMod.checkpointStore.listCheckpoints(projB.id);
  assert.ok(cps.some((c) => c.id === overwriteRes.checkpointId));
});

// C. Credential identifier listing strictly scoped (zero values leaked)
test('C1: listProjectCredentialIds isolates identifiers per project without exposing values', async () => {
  localStorageMock.clear();
  await credMod.saveCredential('global_id', 'SYNTH_GLOBAL', false);
  await credMod.saveProjectCredential('p-alpha', 'vercel_tok', 'SYNTH_ALPHA_TOK', true);
  await credMod.saveProjectCredential('p-beta', 'gh_tok', 'SYNTH_BETA_TOK', false);

  assert.deepEqual(credMod.listProjectCredentialIds('p-alpha'), ['vercel_tok']);
  assert.deepEqual(credMod.listProjectCredentialIds('p-beta'), ['gh_tok']);
  assert.deepEqual(credMod.listProjectCredentialIds('p-empty'), []);

  credMod.clearProjectCredentials('p-alpha');
  assert.deepEqual(credMod.listProjectCredentialIds('p-alpha'), []);
  assert.deepEqual(credMod.listProjectCredentialIds('p-beta'), ['gh_tok']);
});

// D. Performance: ResourceScheduler is no longer statically imported in App.tsx
test('D1: App.tsx imports resourceScheduler dynamically for Resource Panel', () => {
  const appSrc = readFileSync('src/App.tsx', 'utf8');
  assert.doesNotMatch(appSrc, /^import\s+\{\s*resourceScheduler\s*\}\s+from/m);
  assert.match(appSrc, /await import\('\.\/services\/runtime\/runtimeScheduler'\)/);
});

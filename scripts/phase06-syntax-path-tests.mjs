/**
 * Phase 06 focused regression tests:
 * - Issue #135: shared workspacePath normalization + EditProposalService & WorkspaceAdapter parity
 * - Issue #107: AST syntax matching/rewrites (JSX attr, identifier, import specifier, structural search),
 *   comments/strings preservation, malformed/unsupported/excluded skips, overlapping edits,
 *   post-transform re-parse, stale hash rejection, cross-project rejection, mandatory pre-rewrite
 *   checkpoint, cancellation, and settings persistence/reset.
 *
 * Run with: node scripts/phase06-syntax-path-tests.mjs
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

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase06-'));

const tsAbsUrl = pathToFileURL(join(process.cwd(), 'node_modules', 'typescript', 'lib', 'typescript.js')).href;

await build({
  stdin: {
    contents: `
      export * from './src/utils/workspacePath.ts';
      export * from './src/services/ai/editProposalService.ts';
      export * from './src/services/ai/tools/workspaceAdapter.ts';
      export * from './src/services/syntax/syntaxRewriteService.ts';
      export * from './src/services/checkpoints/checkpointStore.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  plugins: [
    {
      name: 'resolve-ts-abs',
      setup(b) {
        b.onResolve({ filter: /^typescript$/ }, () => ({
          path: tsAbsUrl,
          external: true,
        }));
      },
    },
  ],
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);
const {
  normalizeWorkspaceRelativePath,
  EditProposalService,
  WorkspaceAdapter,
  analyzeSyntaxRewrite,
  applySyntaxRewriteBatch,
  applyOffsetEdits,
  hasOverlappingEdits,
  buildValidatedTransformedFile,
  loadSyntaxRewriteSettings,
  saveSyntaxRewriteSettings,
  resetSyntaxRewriteSettings,
  checkpointStore,
} = mod;

test.after(async () => {
  await checkpointStore.close();
  rmSync(outdir, { recursive: true, force: true });
});

async function resetCheckpoints() {
  localStorageMock.clear();
  resetSyntaxRewriteSettings();
  const cps = await checkpointStore.listAllCheckpoints();
  for (const cp of cps) {
    await checkpointStore.deleteCheckpoint(cp.projectId, cp.id, { allowProtected: true });
  }
  await checkpointStore.garbageCollectUnreferencedBlobs();
}

test('A. #135 Path normalization utility + EditProposalService & WorkspaceAdapter parity', () => {
  // Valid paths including leading ./ and ././, mixed separators, dotfiles, Unicode, case preserved
  const validCases = [
    ['./src/App.tsx', 'src/App.tsx'],
    ['././src/App.tsx', 'src/App.tsx'],
    ['./package.json', 'package.json'],
    ['src/App.tsx', 'src/App.tsx'],
    ['src\\components\\Button.tsx', 'src/components/Button.tsx'],
    ['.env', '.env'],
    ['src/.config.json', 'src/.config.json'],
    ['./docs/मराठी.md', 'docs/मराठी.md'],
    ['src/MyFile.TSX', 'src/MyFile.TSX'],
    ['src//double//slash.ts', 'src/double/slash.ts'],
  ];

  for (const [input, expected] of validCases) {
    assert.equal(normalizeWorkspaceRelativePath(input), expected, `normalizeWorkspaceRelativePath(${input})`);
    assert.equal(EditProposalService.normalizePath(input), expected, `EditProposalService.normalizePath(${input})`);
    assert.equal(WorkspaceAdapter.normalizePath(input), expected, `WorkspaceAdapter.normalizePath(${input})`);
  }

  // Unsafe / invalid paths MUST all be rejected
  const unsafeCases = [
    '',
    '   ',
    '.',
    './',
    '../outside.txt',
    './../outside.txt',
    'src/../../outside.txt',
    'src/./App.tsx',
    'src/App.tsx/.',
    'src/',
    '/etc/passwd',
    '\\windows\\system32\\config',
    'C:\\Windows\\system.ini',
    'C:unsafe.txt',
    '\\\\server\\share\\file.txt',
    '//server/share/file.txt',
    'src/bad\0file.ts',
    '%2e%2e/outside.txt',
    'src/%2e%2e/secret.ts',
    'src/__proto__/evil.js',
  ];

  for (const bad of unsafeCases) {
    assert.equal(normalizeWorkspaceRelativePath(bad), null, `should reject: ${JSON.stringify(bad)}`);
    assert.equal(EditProposalService.normalizePath(bad), null, `EditProposalService should reject: ${JSON.stringify(bad)}`);
    assert.equal(WorkspaceAdapter.normalizePath(bad), null, `WorkspaceAdapter should reject: ${JSON.stringify(bad)}`);
  }

  // Verify EditProposalService.parseProposals now accepts ./src/App.tsx!
  const parsed = EditProposalService.parseProposals(
    '<proposed_edit path="./src/App.tsx" action="modify">\nexport const x = 2;\n</proposed_edit>',
    [{ path: 'src/App.tsx', content: 'export const x = 1;' }],
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].path, 'src/App.tsx');
  assert.equal(parsed[0].action, 'modify');
});

test('B. #107 JSX attribute rename preserves comments, strings, unrelated props & respects tag filter', async () => {
  await resetCheckpoints();
  const tsxSource = `
// Keep class="old" in comment untouched
const msg = "class=\\"foo\\" should stay";
export function Demo() {
  return (
    <div>
      <Button class="btn-primary" label="class">Go</Button>
      <span class="keep-span">Hi</span>
    </div>
  );
}
`;
  const files = [
    { path: 'src/Demo.tsx', content: tsxSource, language: 'tsx' },
    { path: 'src/styles.css', content: '.class { color: red; }', language: 'css' },
    { path: 'src/broken.tsx', content: 'export function Broken( { return <div', language: 'tsx' },
    { path: '.env', content: 'API_KEY=secret', language: 'html' },
    { path: '../escape.tsx', content: '<div class="x" />', language: 'tsx' },
  ];

  const analysis = await analyzeSyntaxRewrite('proj-1', files, {
    operation: 'jsx-attribute-rename',
    search: 'class',
    replacement: 'className',
    jsxTagFilter: 'Button',
    scope: 'project',
  });

  assert.equal(analysis.totalMatches, 1);
  assert.equal(analysis.files[0].path, 'src/Demo.tsx');
  assert.equal(analysis.files[0].matches[0].nodeKind, 'JsxAttribute');

  // Verify unsupported, parse-error, excluded-policy, and invalid-path files are reported honestly
  const reasons = new Map(analysis.skipped.map((s) => [s.path, s.reason]));
  assert.equal(reasons.get('src/styles.css'), 'unsupported-language');
  assert.equal(reasons.get('src/broken.tsx'), 'parse-error');
  assert.equal(reasons.get('.env'), 'excluded-policy');
  assert.equal(reasons.get('../escape.tsx'), 'invalid-path');

  const transformed = await buildValidatedTransformedFile(
    'src/Demo.tsx',
    tsxSource,
    analysis.files[0].matches,
  );
  assert.equal(transformed.valid, true);
  assert.ok(transformed.transformedContent.includes('// Keep class="old" in comment untouched'));
  assert.ok(transformed.transformedContent.includes('const msg = "class=\\"foo\\" should stay";'));
  assert.ok(transformed.transformedContent.includes('<Button className="btn-primary" label="class">'));
  assert.ok(transformed.transformedContent.includes('<span class="keep-span">'));
});

test('C. #107 Identifier rewrite, import specifier rename, and structural search', async () => {
  await resetCheckpoints();
  const code = `
import { oldFn } from './utils/oldMod';
// oldFn and oldMod in comment
const label = "oldFn from './utils/oldMod'";
const obj = { oldFn: 1 };
export function run() {
  const x = obj.oldFn;
  return oldFn(x);
}
`;
  const files = [{ path: 'src/run.ts', content: code, language: 'typescript' }];

  // Identifier rewrite (exclude member access by default)
  const idAnalysis = await analyzeSyntaxRewrite('proj-1', files, {
    operation: 'identifier-rewrite',
    search: 'oldFn',
    replacement: 'newFn',
    includeMemberAccess: false,
    scope: 'project',
  });
  const idTransformed = await buildValidatedTransformedFile(
    'src/run.ts',
    code,
    idAnalysis.files[0].matches,
  );
  assert.equal(idTransformed.valid, true);
  assert.ok(idTransformed.transformedContent.includes('// oldFn and oldMod in comment'));
  assert.ok(idTransformed.transformedContent.includes('const label = "oldFn from \'./utils/oldMod\'";'));
  assert.ok(idTransformed.transformedContent.includes('const obj = { oldFn: 1 };'));
  assert.ok(idTransformed.transformedContent.includes('obj.oldFn'));
  assert.ok(idTransformed.transformedContent.includes('return newFn(x);'));
  assert.ok(idTransformed.transformedContent.includes('import { newFn } from'));

  // Import module specifier rename (ignores identical string literal!)
  const impAnalysis = await analyzeSyntaxRewrite('proj-1', files, {
    operation: 'import-specifier-rename',
    search: './utils/oldMod',
    replacement: './utils/newMod',
    scope: 'project',
  });
  assert.equal(impAnalysis.totalMatches, 1);
  const impOut = await buildValidatedTransformedFile(
    'src/run.ts',
    code,
    impAnalysis.files[0].matches,
  );
  assert.ok(impOut.transformedContent.includes("from './utils/newMod';"));
  assert.ok(impOut.transformedContent.includes('const label = "oldFn from \'./utils/oldMod\'";'));

  // Structural search finds CallExpression accurately
  const callSearch = await analyzeSyntaxRewrite('proj-1', files, {
    operation: 'structural-search',
    searchKind: 'call-expression',
    search: 'oldFn',
    scope: 'project',
  });
  assert.equal(callSearch.totalMatches, 1);
  assert.equal(callSearch.files[0].matches[0].nodeKind, 'CallExpression');
});

test('D. #107 Overlap guard, stale source rejection, project isolation, pre-rewrite checkpoint & cancellation', async () => {
  await resetCheckpoints();

  // Overlapping offsets rejected
  assert.equal(
    hasOverlappingEdits([
      { start: 0, end: 5 },
      { start: 4, end: 8 },
    ]),
    true,
  );
  assert.throws(() =>
    applyOffsetEdits('abcdefgh', [
      { start: 0, end: 5, replacementText: 'X' },
      { start: 4, end: 8, replacementText: 'Y' },
    ]),
  );

  // Cancellation aborts cleanly
  const ac = new AbortController();
  ac.abort();
  const cancelled = await analyzeSyntaxRewrite(
    'proj-1',
    [{ path: 'src/a.ts', content: 'const a = 1;', language: 'typescript' }],
    { operation: 'identifier-rewrite', search: 'a', replacement: 'b', scope: 'project' },
    ac.signal,
  );
  assert.equal(cancelled.cancelled, true);

  const files = [
    { path: 'src/a.ts', content: 'export const alpha = 1;', language: 'typescript' },
    { path: 'src/b.ts', content: 'export const keep = 2;', language: 'typescript' },
  ];
  const analysis = await analyzeSyntaxRewrite('proj-1', files, {
    operation: 'identifier-rewrite',
    search: 'alpha',
    replacement: 'beta',
    scope: 'project',
  });

  // Wrong activeProjectId rejected
  const wrongProj = await applySyntaxRewriteBatch({
    projectId: 'proj-1',
    activeProjectId: 'proj-2',
    analysis,
    selectedMatchIds: new Set(analysis.files[0].matches.map((m) => m.id)),
    currentFiles: files,
    applyFiles: async () => {},
  });
  assert.equal(wrongProj.ok, false);
  assert.match(wrongProj.error, /project changed/i);

  // Stale content after analysis rejected
  const staleRes = await applySyntaxRewriteBatch({
    projectId: 'proj-1',
    activeProjectId: 'proj-1',
    analysis,
    selectedMatchIds: new Set(analysis.files[0].matches.map((m) => m.id)),
    currentFiles: [
      { path: 'src/a.ts', content: 'export const alpha = 999;', language: 'typescript' },
      files[1],
    ],
    applyFiles: async () => {},
  });
  assert.equal(staleRes.ok, false);
  assert.match(staleRes.skippedFiles[0].reason, /stale/i);

  // Valid selective apply creates mandatory pre-rewrite checkpoint & touches only src/a.ts
  let capturedUpdates = null;
  const okRes = await applySyntaxRewriteBatch({
    projectId: 'proj-1',
    activeProjectId: 'proj-1',
    analysis,
    selectedMatchIds: new Set(analysis.files[0].matches.map((m) => m.id)),
    currentFiles: files,
    applyFiles: async (updates) => {
      capturedUpdates = updates;
    },
  });
  assert.equal(okRes.ok, true);
  assert.ok(okRes.preRewriteCheckpointId);
  assert.deepEqual(capturedUpdates.map((u) => u.path), ['src/a.ts']);
  assert.equal(capturedUpdates[0].content, 'export const beta = 1;');

  const preFiles = await checkpointStore.readCheckpointFiles('proj-1', okRes.preRewriteCheckpointId);
  assert.equal(preFiles.find((f) => f.path === 'src/a.ts')?.content, 'export const alpha = 1;');

  // Settings persistence & reset
  const saved = saveSyntaxRewriteSettings({
    defaultScope: 'folder',
    maxFileSizeKb: 1024,
    includeMemberAccess: true,
    defaultDiffMode: 'inline',
  });
  assert.deepEqual(loadSyntaxRewriteSettings(), saved);
  const reset = resetSyntaxRewriteSettings();
  assert.equal(reset.defaultScope, 'project');
  assert.equal(reset.maxFileSizeKb, 512);
});

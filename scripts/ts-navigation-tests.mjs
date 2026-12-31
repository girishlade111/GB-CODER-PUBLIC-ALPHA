#!/usr/bin/env node
/**
 * Unit regression tests for TypeScript semantic navigation helpers
 * (`Go to Implementation` and `Go to Type Definition`).
 */

import assert from 'node:assert/strict';
import esbuild from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbcoder-tsnav-'));
const outFile = path.join(tmpDir, 'tsNavigationTypes.mjs');

await esbuild.build({
  entryPoints: ['src/services/editor/tsNavigationTypes.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: outFile,
});

const mod = await import(pathToFileURL(outFile).href);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('isTsNavFilePath accepts TS/JS/JSX/TSX/tsconfig and excludes node_modules & non-code', () => {
  assert.equal(mod.isTsNavFilePath('src/app.ts'), true);
  assert.equal(mod.isTsNavFilePath('src/Widget.tsx'), true);
  assert.equal(mod.isTsNavFilePath('src/util.mjs'), true);
  assert.equal(mod.isTsNavFilePath('src/types.d.ts'), true);
  assert.equal(mod.isTsNavFilePath('tsconfig.json'), true);
  assert.equal(mod.isTsNavFilePath('node_modules/pkg/index.d.ts'), false);
  assert.equal(mod.isTsNavFilePath('README.md'), false);
  assert.equal(mod.isTsNavFilePath('styles.css'), false);
});

test('offsetToLineColumn & textSpanToMonacoRange handle LF, CRLF, and EOF bounds', () => {
  const lf = 'abc\ndefg\nhi';
  assert.deepEqual(mod.offsetToLineColumn(lf, 0), { lineNumber: 1, column: 1 });
  assert.deepEqual(mod.offsetToLineColumn(lf, 4), { lineNumber: 2, column: 1 });
  assert.deepEqual(mod.offsetToLineColumn(lf, 6), { lineNumber: 2, column: 3 });
  assert.deepEqual(mod.offsetToLineColumn(lf, 999), { lineNumber: 3, column: 3 });

  const crlf = 'abc\r\ndefg\r\nhi';
  assert.deepEqual(mod.offsetToLineColumn(crlf, 5), { lineNumber: 2, column: 1 });
  assert.deepEqual(mod.offsetToLineColumn(crlf, 11), { lineNumber: 3, column: 1 });

  const r = mod.textSpanToMonacoRange('file:///__gb_projects__/p1/src/a.ts', crlf, 5, 4);
  assert.deepEqual(r, {
    uri: 'file:///__gb_projects__/p1/src/a.ts',
    startLineNumber: 2,
    startColumn: 1,
    endLineNumber: 2,
    endColumn: 5,
  });
});

test('buildProjectTsFiles overlays live unsaved models and blocks foreign project URIs', () => {
  const files = mod.buildProjectTsFiles(
    'proj-a',
    [
      { path: 'src/iface.ts', content: 'export interface Service { run(): void; }' },
      { path: 'src/readme.md', content: '# ignore' },
      { path: 'node_modules/x/index.d.ts', content: 'declare const x: number;' },
    ],
    [
      {
        uri: 'file:///__gb_projects__/proj-a/src/iface.ts',
        content: 'export interface Service { run(): string; }',
      },
      {
        uri: 'file:///__gb_projects__/proj-a/src/unsaved.ts',
        content: 'export const unsaved = 1;',
      },
      {
        uri: 'file:///__gb_projects__/proj-b/src/secret.ts',
        content: 'export const secret = 42;',
      },
    ],
  );

  assert.equal(files.length, 2);
  const iface = files.find((f) => f.path === 'src/iface.ts');
  assert.ok(iface && iface.content.includes('string'), 'Live overlay should override workspace file');
  assert.ok(files.some((f) => f.path === 'src/unsaved.ts'), 'Unsaved same-project model should be included');
  assert.ok(!files.some((f) => f.path.includes('secret')), 'Foreign project file must be excluded');
});

test('isTsNavResultOwnedByProject enforces strict project ownership', () => {
  assert.equal(mod.isTsNavResultOwnedByProject('file:///__gb_projects__/p1/src/a.ts', 'p1'), true);
  assert.equal(mod.isTsNavResultOwnedByProject('file:///__gb_projects__/p2/src/a.ts', 'p1'), false);
  assert.equal(mod.isTsNavResultOwnedByProject('file:///tmp/other.ts', 'p1'), false);
  assert.equal(mod.isTsNavResultOwnedByProject('', 'p1'), false);
  assert.equal(mod.isTsNavResultOwnedByProject('file:///__gb_projects__/p1/src/a.ts', ''), false);
});

test('dedupeTsNavLocations removes duplicate spans while preserving order', () => {
  const a = { uri: 'file:///__gb_projects__/p1/src/a.ts', startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 5 };
  const b = { uri: 'file:///__gb_projects__/p1/src/b.ts', startLineNumber: 4, startColumn: 3, endLineNumber: 4, endColumn: 8 };
  const out = mod.dedupeTsNavLocations([a, { ...a }, b, { ...b }]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], a);
  assert.deepEqual(out[1], b);
});

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\nALL ${passed} TS NAVIGATION UNIT TESTS PASSED`);

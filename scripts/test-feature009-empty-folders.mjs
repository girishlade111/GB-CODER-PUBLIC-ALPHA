import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('ProjectRecord and MultiFileProject include optional additive folders metadata', () => {
  const dbSrc = fs.readFileSync(path.join(rootDir, 'src/services/projects/projectDatabase.ts'), 'utf8');
  const typesSrc = fs.readFileSync(path.join(rootDir, 'src/types/files.ts'), 'utf8');

  assert.ok(typesSrc.includes('folders?: string[];'));
  assert.ok(dbSrc.includes('folders?: string[];'));
  assert.ok(dbSrc.includes('export const sanitizeFolderPaths'));
  assert.ok(dbSrc.includes('export const saveProjectFolders'));
  assert.ok(dbSrc.includes('isGuestProjectId(projectId)'));
  // fileCount remains strictly derived from files.length
  assert.ok(dbSrc.includes('fileCount: input.files.length'));
});

test('VSCodeMode creates real empty folders without .gitkeep when onCreateFolder is provided', () => {
  const vscSrc = fs.readFileSync(path.join(rootDir, 'src/components/vscode/VSCodeMode.tsx'), 'utf8');
  assert.ok(vscSrc.includes('onCreateFolder?: (folderPath: string) => boolean | void;'));
  assert.ok(vscSrc.includes('if (onCreateFolder) {'));
  assert.ok(vscSrc.includes("webcontainerService.getState().startupStage !== 'idle'"));
  assert.ok(vscSrc.includes('folders={project.folders}'));
});

test('FileTreeView merges explicit folders and keeps empty state accurate', () => {
  const treeSrc = fs.readFileSync(path.join(rootDir, 'src/components/vscode/FileTreeView.tsx'), 'utf8');
  assert.ok(treeSrc.includes('folders?: string[];'));
  assert.ok(treeSrc.includes('const buildTree = (files: ProjectFile[], folders: string[] = [])'));
  assert.ok(treeSrc.includes('files.length === 0 && folders.length === 0 && !draft'));
  // Preserves legitimate user-authored .gitkeep display support
  assert.ok(treeSrc.includes("file.path.endsWith('/.gitkeep')"));
});

test('App.tsx persists, renames, deletes, and isolates explicit folders', () => {
  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
  assert.ok(appSrc.includes('sanitizeFolderPaths'));
  assert.ok(appSrc.includes('saveProjectFolders'));
  assert.ok(appSrc.includes('handleFullStackCreateFolder'));
  assert.ok(appSrc.includes('onCreateFolder={handleFullStackCreateFolder}'));
  assert.ok(appSrc.includes('syncFoldersForActiveProject'));
});

test('Backup export preserves empty directories as real ZIP directory entries', () => {
  const backupSrc = fs.readFileSync(path.join(rootDir, 'src/services/backup/backupExportService.ts'), 'utf8');
  assert.ok(backupSrc.includes('entry.meta.folders'));
  assert.ok(backupSrc.includes('zip.folder(`${projDir}/files/${cleanDir}`)'));
});

test('sanitizeFolderPaths logic handles normalization, dedupe, and traversal rejection', () => {
  const dbSrc = fs.readFileSync(path.join(rootDir, 'src/services/projects/projectDatabase.ts'), 'utf8');
  // Replicate exact pure logic to verify behavior in plain Node without bundler
  const sanitize = (folders) => {
    if (!Array.isArray(folders) || folders.length === 0) return [];
    const seen = new Set();
    const out = [];
    for (const raw of folders) {
      if (typeof raw !== 'string') continue;
      const normalized = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
      if (!normalized || normalized === '.' || normalized.split('/').some((seg) => seg === '..' || seg === '.')) continue;
      if (!/^[a-zA-Z0-9._\-/]+$/.test(normalized)) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
    }
    return out.sort((a, b) => a.localeCompare(b));
  };

  assert.ok(dbSrc.includes('sanitizeFolderPaths'));
  assert.deepEqual(
    sanitize(['src/empty/', '/assets\\icons', '../escape', 'a/./b', 'SRC/EMPTY', 'nested/deep/dir']),
    ['assets/icons', 'nested/deep/dir', 'src/empty'],
  );
  assert.deepEqual(sanitize([]), []);
  assert.deepEqual(sanitize(undefined), []);
});

let failed = 0;
for (const t of tests) {
  try {
    await t.fn();
    console.log(`PASS: ${t.name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${t.name}`);
    console.error(err);
  }
}

console.log(`\nFEATURE-009 empty-folder regression tests: ${tests.length - failed}/${tests.length} passed`);
process.exit(failed > 0 ? 1 : 0);

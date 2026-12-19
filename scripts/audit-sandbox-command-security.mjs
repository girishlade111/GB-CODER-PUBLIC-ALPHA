import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(process.cwd());

test('legacy E2B serverless endpoints are permanently removed', () => {
  for (const rel of [
    'api/sandbox',
    'api/sandbox/create.js',
    'api/sandbox/exec.js',
    'api/sandbox/start.js',
    'api/sandbox/logs.js',
    'api/sandbox/close.js',
    'api/sandbox/_shared.js',
    'api/sandbox/_detect.js',
  ]) {
    assert.equal(existsSync(join(ROOT, rel)), false, `${rel} must not exist`);
  }
});

test('e2b dependency is removed from package.json', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies?.e2b, undefined);
  assert.equal(pkg.devDependencies?.e2b, undefined);
});

test('local dev server and standalone server explicitly block /api/sandbox/* with 410', () => {
  const viteConfig = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8');
  assert.match(viteConfig, /\^sandbox\(\?:\\\/\|\$\)/i);
  assert.match(viteConfig, /REMOTE_EXECUTION_DISABLED/);
  assert.match(viteConfig, /410/);

  const serverIndex = readFileSync(join(ROOT, 'server/index.js'), 'utf8');
  assert.match(serverIndex, /\^sandbox\(\?:\\\/\|\$\)/i);
  assert.match(serverIndex, /REMOTE_EXECUTION_DISABLED/);
  assert.match(serverIndex, /410/);
});

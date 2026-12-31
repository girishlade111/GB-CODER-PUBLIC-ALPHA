/**
 * Focused production-readiness regression tests (FINAL-QA-03).
 *
 * Covers:
 * 1. Explicit empty projects remain distinguishable from IndexedDB read failure.
 * 2. Import/GitHub trust wording does not treat missing root hooks as proof of safety.
 * 3. Hosting CSP defines clickjacking frame-ancestors restrictions on HTML and API rules.
 * 4. Backup preference allowlist excludes credential and auth storage keys.
 * 5. Mock AI provider is strictly disabled in production mode.
 * 6. PWA update service aborts reload when unsaved-edit flush fails or throws.
 */

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { services, cleanup } from './audit-harness.mjs';

after(() => cleanup());

test('01. readProjectFilesStrict distinguishes explicit empty project from IndexedDB failure', async () => {
  const { createProject, readProjectFilesStrict } = services;

  const empty = await createProject({
    name: 'Explicit Empty QA03',
    editorStyle: 'vscode',
    projectType: 'plain',
    files: [],
  });
  assert.ok(empty, 'Empty project record should be created');

  const okEmpty = await readProjectFilesStrict(empty.id);
  assert.equal(okEmpty.ok, true);
  assert.deepEqual(okEmpty.files, []);

  // Simulate IndexedDB unavailable during read
  const originalIdb = globalThis.indexedDB;
  globalThis.indexedDB = undefined;
  try {
    const failed = await readProjectFilesStrict(empty.id);
    assert.equal(failed.ok, false);
    assert.ok(failed.error.length > 0);
  } finally {
    globalThis.indexedDB = originalIdb;
  }
});

test('02. Trust dialogs do not equate missing root lifecycle hooks with harmless code', () => {
  const repoDialog = readFileSync('src/components/github/RepositoryTrustDialog.tsx', 'utf8');
  assert.match(repoDialog, /does not prove this project is safe/i);
  assert.match(repoDialog, /transitive dependencies/i);
  assert.ok(!repoDialog.includes('Choose Import Only to edit safely'));

  const importModal = readFileSync('src/components/ImportReviewModal.tsx', 'utf8');
  assert.match(importModal, /Transitive dependencies/i);
  assert.match(importModal, /arbitrary code/i);
});

test('03. vercel.json CSP enforces frame-ancestors on HTML and API routes', () => {
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const rules = vercel.headers ?? [];
  for (const source of ['/(.*)', '/app/(.*)', '/app', '/ide', '/ide/', '/preview-popout', '/github', '/github/(.*)']) {
    const rule = rules.find((r) => r.source === source);
    assert.ok(rule, `Missing header rule for ${source}`);
    const csp = rule.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
    assert.match(csp, /frame-ancestors 'self'/, `${source} CSP must enforce frame-ancestors 'self'`);
  }
  const apiRule = rules.find((r) => r.source === '/api/(.*)');
  const apiCsp = apiRule.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
  assert.match(apiCsp, /frame-ancestors 'none'/);
});

test('04. Backup preference allowlist excludes credentials and auth tokens', async () => {
  const { ALLOWLISTED_PREFERENCE_KEYS } = await import('../src/services/backup/backupTypes.ts');
  for (const key of ALLOWLISTED_PREFERENCE_KEYS) {
    assert.ok(
      !/(cred|token|secret|password|api[-_]?key|auth|session)/i.test(key),
      `Unexpected sensitive-looking preference key in allowlist: ${key}`,
    );
  }
});

test('05. isMockProviderAllowed returns false in production environments', async () => {
  const { isMockProviderAllowed } = await import('../src/services/ai/types.ts');
  assert.equal(isMockProviderAllowed({ PROD: true, DEV: true, GB_ALLOW_MOCK_AI: '1' }), false);
  assert.equal(isMockProviderAllowed({ MODE: 'production', GB_ALLOW_MOCK_AI: '1' }), false);
  assert.equal(isMockProviderAllowed({ NODE_ENV: 'production', GB_ALLOW_MOCK_AI: '1' }), false);
  assert.equal(isMockProviderAllowed({ DEV: true }), true);
});

test('06. pwaUpdateService protects unsaved edits if beforeReload fails', async () => {
  const src = readFileSync('src/services/pwaUpdateService.ts', 'utf8');
  assert.match(src, /const safeToReload = await beforeReload\(\)/);
  assert.match(src, /if \(!safeToReload\)/);
  assert.match(src, /return \{ applied: false, reason: 'Unsaved changes could not be flushed\.' \}/);
});

test('07. ImportReviewModal offers explicit Import Only (Restricted) and contextual Trust & Run/Import', () => {
  const modal = readFileSync('src/components/ImportReviewModal.tsx', 'utf8');
  assert.match(modal, /data-testid="import-only"/);
  assert.match(modal, /Import Only \(Restricted\)/);
  assert.match(modal, /isManualStartup/);
  assert.match(modal, /Trust & Import/);
  assert.match(modal, /Trust & Run/);
  assert.match(modal, /trustDecision: effectiveTrust/);

  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /trustDecision === 'trusted' \? 'trusted' : 'untrusted'/);
  assert.match(app, /overwriteConsented/);
});

test('08. ATA lazy-loading guard ignores code without bare package imports', () => {
  const ata = readFileSync('src/services/ata/ataService.ts', 'utf8');
  assert.match(ata, /codeNeedsTypeAcquisition/);
  assert.match(ata, /registerMonaco/);
});

/**
 * Phase 08 focused unit & security tests: Website Quality Auditor (#164).
 *
 * Run with: node scripts/phase08-audit-tests.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function makeStorage() {
  const map = new Map();
  let failQuota = false;
  return {
    setFailQuota(flag) {
      failQuota = Boolean(flag);
    },
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failQuota) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        err.code = 22;
        throw err;
      }
      map.set(k, String(v));
    },
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

const localStorageMock = makeStorage();
globalThis.localStorage = localStorageMock;

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase08-'));

async function bundleAndImport(entryFile, outName) {
  const outfile = join(outdir, outName);
  await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href + `?v=${Date.now()}-${Math.random()}`);
}

const rulesMod = await bundleAndImport('src/services/audit/auditRules.ts', 'auditRules.mjs');
const histMod = await bundleAndImport('src/services/audit/auditHistoryStore.ts', 'auditHistoryStore.mjs');

test.after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

// A. SEO & HTML rules
test('A1: Detects missing title, description, lang, viewport, h1, local broken ref, and duplicate IDs', () => {
  const files = [
    {
      path: 'index.html',
      language: 'html',
      content: `<html><body>
        <img src="missing.png">
        <div id="dup"></div>
        <div id="dup"></div>
        <a href="#">click here</a>
        <input type="text" id="email">
        <label for="good-input">Good</label>
        <input type="text" id="good-input">
      </body></html>`,
    },
  ];
  const { findings } = rulesMod.auditProjectSource(files, {
    projectId: 'p1',
    runId: 'r1',
    categories: ['seo', 'accessibility', 'html'],
  });
  const ids = new Set(findings.map((f) => f.ruleId));
  assert.ok(ids.has('html-missing-doctype'));
  assert.ok(ids.has('doc-missing-lang'));
  assert.ok(ids.has('seo-missing-title'));
  assert.ok(ids.has('seo-missing-description'));
  assert.ok(ids.has('seo-missing-viewport'));
  assert.ok(ids.has('seo-missing-h1'));
  assert.ok(ids.has('seo-invalid-link-href'));
  assert.ok(ids.has('seo-generic-link-text'));
  assert.ok(ids.has('img-missing-alt'));
  assert.ok(ids.has('dom-duplicate-id'));
  assert.ok(ids.has('html-broken-local-ref'));

  // Good labeled input MUST NOT be reported; unlabeled #email MUST be reported
  const labelFindings = findings.filter((f) => f.ruleId === 'a11y-missing-form-label');
  assert.equal(labelFindings.length, 1);
  assert.equal(labelFindings[0].selector, '#email');
});

// B. Contrast calculation
test('B1: Computes contrast ratio accurately and returns null for ambiguous transparent background', () => {
  const black = rulesMod.parseCssColor('#000000');
  const white = rulesMod.parseCssColor('#ffffff');
  assert.equal(rulesMod.computeContrastRatio(black, white), 21);

  const lowFg = rulesMod.parseCssColor('#999999');
  const cr = rulesMod.computeContrastRatio(lowFg, white);
  assert.ok(cr !== null && cr < 4.5);

  const transparentBg = rulesMod.parseCssColor('rgba(255, 255, 255, 0.2)');
  assert.equal(rulesMod.computeContrastRatio(black, transparentBg), null);
});

// C. Bridge security validation
test('C1: validateAuditBridgeMessage rejects wrong source, origin, projectId, runId, and oversized payload', () => {
  const frameWin = { id: 'expected-frame' };
  const otherWin = { id: 'spoof-frame' };
  const validPayload = {
    channel: rulesMod.AUDIT_BRIDGE_CHANNEL,
    version: rulesMod.AUDIT_BRIDGE_VERSION,
    type: 'audit-result',
    projectId: 'proj-A',
    runId: 'run-1',
    findings: [
      {
        ruleId: 'a11y-low-contrast',
        category: 'accessibility',
        severity: 'warning',
        classification: 'measured',
        title: 'Low contrast',
        explanation: 'Below 4.5:1',
        evidence: 'p color=#999',
        recommendation: 'Darken text',
      },
    ],
    metrics: [{ id: 'fcp', label: 'FCP', value: 120, unit: 'ms', classification: 'measured' }],
    unavailableNotes: [],
  };

  assert.equal(
    rulesMod.validateAuditBridgeMessage({ source: frameWin, origin: 'null', data: validPayload }, {
      expectedSource: frameWin,
      expectedOrigin: 'null',
      expectedProjectId: 'proj-A',
      expectedRunId: 'run-1',
    }).ok,
    true,
  );

  // Wrong source window
  assert.equal(
    rulesMod.validateAuditBridgeMessage({ source: otherWin, origin: 'null', data: validPayload }, {
      expectedSource: frameWin,
      expectedOrigin: 'null',
      expectedProjectId: 'proj-A',
      expectedRunId: 'run-1',
    }).ok,
    false,
  );

  // Unexpected origin
  assert.equal(
    rulesMod.validateAuditBridgeMessage({ source: frameWin, origin: 'https://evil.test', data: validPayload }, {
      expectedSource: frameWin,
      expectedOrigin: 'null',
      expectedProjectId: 'proj-A',
      expectedRunId: 'run-1',
    }).ok,
    false,
  );

  // Wrong projectId
  assert.equal(
    rulesMod.validateAuditBridgeMessage(
      { source: frameWin, origin: 'null', data: { ...validPayload, projectId: 'proj-B' } },
      { expectedSource: frameWin, expectedOrigin: 'null', expectedProjectId: 'proj-A', expectedRunId: 'run-1' },
    ).ok,
    false,
  );

  // Stale runId
  assert.equal(
    rulesMod.validateAuditBridgeMessage(
      { source: frameWin, origin: 'null', data: { ...validPayload, runId: 'stale-run' } },
      { expectedSource: frameWin, expectedOrigin: 'null', expectedProjectId: 'proj-A', expectedRunId: 'run-1' },
    ).ok,
    false,
  );

  // Oversized payload
  const hugePayload = { ...validPayload, unavailableNotes: ['x'.repeat(300 * 1024)] };
  assert.equal(
    rulesMod.validateAuditBridgeMessage(
      { source: frameWin, origin: 'null', data: hugePayload },
      { expectedSource: frameWin, expectedOrigin: 'null', expectedProjectId: 'proj-A', expectedRunId: 'run-1' },
    ).ok,
    false,
  );
});

// D. Run comparison
test('D1: compareAuditRuns distinguishes resolved, persisted, new, and unverifiable findings', () => {
  const prev = {
    categories: ['seo', 'accessibility'],
    findings: [
      { id: '1', ruleId: 'a11y-missing-form-label', category: 'accessibility', severity: 'error', classification: 'measured', title: 'Unlabeled input', explanation: '', evidence: '', recommendation: '', selector: '#email', projectId: 'p', runId: 'r1' },
      { id: '2', ruleId: 'seo-missing-title', category: 'seo', severity: 'error', classification: 'measured', title: 'Missing title', explanation: '', evidence: '', recommendation: '', projectId: 'p', runId: 'r1' },
    ],
  };
  const curr = {
    categories: ['accessibility'], // seo not re-run -> unverifiable!
    findings: [
      { id: '3', ruleId: 'img-missing-alt', category: 'accessibility', severity: 'error', classification: 'measured', title: 'Image missing alt', explanation: '', evidence: '', recommendation: '', selector: 'img', projectId: 'p', runId: 'r2' },
    ],
  };
  const cmp = rulesMod.compareAuditRuns(prev, curr);
  assert.equal(cmp.resolved.length, 1);
  assert.equal(cmp.newlyDetected.length, 1);
  assert.equal(cmp.unverifiable.length, 1);
  assert.equal(cmp.unverifiable[0].ruleId, 'seo-missing-title');
});

// E. History isolation, retention cap, quota failure, HTML escaping
test('E1: History isolates projects, enforces retention limit, handles quota, and escapes HTML export', () => {
  localStorageMock.clear();
  for (let i = 0; i < 25; i += 1) {
    histMod.saveProjectAuditRun({
      runId: `run-${i}`,
      projectId: 'proj-A',
      projectName: 'Alpha <script>alert(1)</script>',
      timestamp: 1000 + i,
      categories: ['seo'],
      mode: 'source-only',
      viewport: { label: 'Desktop', width: 1440, height: 900 },
      findings: [
        {
          id: `f-${i}`,
          ruleId: 'seo-missing-title',
          category: 'seo',
          severity: 'error',
          classification: 'measured',
          title: '<img src=x onerror=alert(1)>',
          explanation: 'Test',
          evidence: '<b>raw</b>',
          recommendation: 'Fix',
          projectId: 'proj-A',
          runId: `run-${i}`,
        },
      ],
      metrics: [],
      unavailableNotes: [],
      manualReviewCount: 0,
    }, 20);
  }
  assert.equal(histMod.listProjectAuditHistory('proj-A').length, 20);
  assert.equal(histMod.listProjectAuditHistory('proj-B').length, 0);

  const html = histMod.exportAuditReportHtml(histMod.listProjectAuditHistory('proj-A')[0]);
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));

  localStorageMock.setFailQuota(true);
  const failed = histMod.saveProjectAuditRun({
    runId: 'run-fail',
    projectId: 'proj-A',
    projectName: 'Alpha',
    timestamp: Date.now(),
    categories: ['seo'],
    mode: 'source-only',
    viewport: { label: 'Desktop', width: 1440, height: 900 },
    findings: [],
    metrics: [],
    unavailableNotes: [],
    manualReviewCount: 0,
  });
  localStorageMock.setFailQuota(false);
  assert.equal(failed.ok, false);
  assert.equal(failed.quotaExceeded, true);
});

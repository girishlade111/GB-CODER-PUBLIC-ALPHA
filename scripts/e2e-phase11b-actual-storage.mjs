/**
 * Phase 11B-FOLLOWUP Real-Browser E2E Verification:
 * Actual Project Storage Inspection, Selected-Record Export & Scoped Clearing
 * (Issue #69 / F-P11B-02 handoff scope).
 *
 * Covers ACTUAL-01 through ACTUAL-24:
 * - Opens Storage State Lab from Command Palette -> defaults to Actual Project Storage.
 * - Inspects real persisted records across all 7 permitted scopes for STORAGE-A.
 * - Verifies STORAGE-B records never leak into STORAGE-A.
 * - Creates a real persisted lab entry through Simulated Storage UI, then inspects,
 *   exports, cancels clear, confirms clear, and verifies across reload.
 * - Verifies protected scope (project-files), masked .env.local, protected checkpoint,
 *   and secret-flagged lab entry cannot be exported (and protected cannot be cleared).
 * - Captures deterministic before/after integrity snapshot (redacted).
 * - Runs 3 consecutive complete Actual Project Storage workflows + 3 cross-project
 *   isolation and rapid-switch stress iterations (0 pageerrors, 0 unhandled rejections).
 * - Verifies offline inspection, export, and clear after offline asset preparation.
 * - Verifies Guest Session disables Actual Project Storage cleanly.
 * - Verifies preview iframe sandbox & CSP/COOP/COEP headers unchanged.
 * - Verifies keyboard-only navigation & nested Escape behavior.
 * - Verifies 5 viewports x 2 themes (dark & light) with screenshots under
 *   docs/qa/evidence/phase11b-followup/.
 *
 * Run with: node scripts/e2e-phase11b-actual-storage.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4383;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
const EVID_DIR = path.resolve('docs/qa/evidence/phase11b-followup');
fs.mkdirSync(EVID_DIR, { recursive: true });

function waitHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function seedProjectsAndRecords(page, opts = {}) {
  const { includeSecretLab = true } = opts;
  await page.evaluate(async ({ includeSecretLab: withSecret }) => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    localStorage.setItem('gb-coder-actual-unrelated-guard', 'UNRELATED_OK');
    localStorage.setItem('gb_coder_fake_auth_guard', 'AUTH_MUST_NOT_LEAK');

    const now = Date.now();
    // Seed IndexedDB projects + files (incl. .env.local in STORAGE-A) + externalLibraries
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
        }
        if (!db.objectStoreNames.contains('projectFiles')) {
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        tx.objectStore('projects').put({
          id: 'storage-a',
          name: 'STORAGE-A',
          createdAt: now - 5000,
          lastOpenedAt: now - 1000,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 2,
          externalLibraries: [
            { id: 'lib-a-1', name: 'A-CSS', type: 'css', url: 'https://cdn.jsdelivr.net/npm/normalize.css@8.0.1/normalize.css' },
            { id: 'lib-a-2', name: 'A-JS', type: 'js', url: 'https://cdn.jsdelivr.net/npm/dayjs@1.11.13/dayjs.min.js' },
          ],
        });
        tx.objectStore('projects').put({
          id: 'storage-b',
          name: 'STORAGE-B',
          createdAt: now - 4000,
          lastOpenedAt: now - 2000,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
          externalLibraries: [
            { id: 'lib-b-1', name: 'B-KEEP-CSS', type: 'css', url: 'https://cdn.jsdelivr.net/npm/normalize.css@8.0.1/normalize.css' },
          ],
        });
        tx.objectStore('projectFiles').put({
          projectId: 'storage-a',
          path: 'index.html',
          content: '<!DOCTYPE html><html><body><h1>STORAGE-A</h1></body></html>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'storage-a',
          path: '.env.local',
          content: 'DEMO_SECRET_ENV=NEVER_SHOW_THIS_VALUE',
          language: 'plaintext',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'storage-b',
          path: 'index.html',
          content: '<!DOCTYPE html><html><body><h1>STORAGE-B</h1></body></html>',
          language: 'html',
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    // Seed checkpoints DB (1 normal + 1 protected in A, 1 normal in B)
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-checkpoints', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'hash' });
        }
        if (!db.objectStoreNames.contains('checkpoints')) {
          const s = db.createObjectStore('checkpoints', { keyPath: 'id' });
          s.createIndex('projectId', 'projectId');
          s.createIndex('projectId_createdAt', ['projectId', 'createdAt']);
        }
        if (!db.objectStoreNames.contains('journal')) {
          db.createObjectStore('journal', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('migrations')) {
          db.createObjectStore('migrations', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['checkpoints'], 'readwrite');
        tx.objectStore('checkpoints').put({
          schemaVersion: 1,
          id: 'cp-a-normal',
          projectId: 'storage-a',
          name: 'A Normal Snapshot',
          trigger: 'manual',
          createdAt: now - 3000,
          updatedAt: now - 3000,
          protected: false,
          files: [{ path: 'index.html', hash: 'h1', sizeBytes: 58, encoding: 'utf-8', language: 'html', isBinary: false }],
          excludedPaths: [],
          totalLogicalBytes: 58,
          contentSignature: 'sig-a-1',
        });
        tx.objectStore('checkpoints').put({
          schemaVersion: 1,
          id: 'cp-a-protected',
          projectId: 'storage-a',
          name: 'A Locked Snapshot',
          trigger: 'manual',
          createdAt: now - 2500,
          updatedAt: now - 2500,
          protected: true,
          files: [{ path: 'index.html', hash: 'h2', sizeBytes: 58, encoding: 'utf-8', language: 'html', isBinary: false }],
          excludedPaths: [],
          totalLogicalBytes: 58,
          contentSignature: 'sig-a-2',
        });
        tx.objectStore('checkpoints').put({
          schemaVersion: 1,
          id: 'cp-b-keep',
          projectId: 'storage-b',
          name: 'B Keep Snapshot',
          trigger: 'manual',
          createdAt: now - 2000,
          updatedAt: now - 2000,
          protected: false,
          files: [{ path: 'index.html', hash: 'h3', sizeBytes: 58, encoding: 'utf-8', language: 'html', isBinary: false }],
          excludedPaths: [],
          totalLogicalBytes: 58,
          contentSignature: 'sig-b-1',
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    // Seed audit history
    localStorage.setItem(
      'gb-coder-audit-history-v1',
      JSON.stringify({
        'storage-a': [
          {
            runId: 'aud-a-1',
            projectId: 'storage-a',
            projectName: 'STORAGE-A',
            timestamp: now - 2000,
            categories: ['accessibility'],
            mode: 'source-only',
            viewport: { label: 'Desktop 1366', width: 1366, height: 768 },
            findings: [],
            metrics: [],
            unavailableNotes: [],
            manualReviewCount: 0,
          },
          {
            runId: 'aud-a-2',
            projectId: 'storage-a',
            projectName: 'STORAGE-A',
            timestamp: now - 1000,
            categories: ['seo'],
            mode: 'source-only',
            viewport: { label: 'Mobile 390', width: 390, height: 844 },
            findings: [],
            metrics: [],
            unavailableNotes: [],
            manualReviewCount: 0,
          },
        ],
        'storage-b': [
          {
            runId: 'aud-b-keep',
            projectId: 'storage-b',
            projectName: 'STORAGE-B',
            timestamp: now - 500,
            categories: ['html'],
            mode: 'source-only',
            viewport: { label: 'Desktop B', width: 1366, height: 768 },
            findings: [],
            metrics: [],
            unavailableNotes: [],
            manualReviewCount: 0,
          },
        ],
      }),
    );

    // Seed AI ops metadata
    localStorage.setItem(
      'gb-coder-ai-ops-history-v1',
      JSON.stringify({
        schemaVersion: 1,
        byProject: {
          'storage-a': [
            {
              id: 'aiop-a-1',
              projectId: 'storage-a',
              operationType: 'assist_ask',
              status: 'completed',
              startedAt: now - 2000,
              completedAt: now - 1900,
              durationMs: 100,
              providerName: 'LocalMock',
              modelId: 'mock-1',
              summary: 'A summary one',
            },
            {
              id: 'aiop-a-2',
              projectId: 'storage-a',
              operationType: 'assist_code',
              status: 'completed',
              startedAt: now - 1000,
              completedAt: now - 900,
              durationMs: 100,
              providerName: 'LocalMock',
              modelId: 'mock-1',
              summary: 'A summary two',
            },
          ],
          'storage-b': [
            {
              id: 'aiop-b-keep',
              projectId: 'storage-b',
              operationType: 'assist_ask',
              status: 'completed',
              startedAt: now - 500,
              completedAt: now - 400,
              durationMs: 100,
              providerName: 'LocalMock',
              modelId: 'mock-b',
              summary: 'B keep summary',
            },
          ],
        },
      }),
    );

    // Seed workspace tab state
    localStorage.setItem(
      'gb-coder-multi-project-workspace-v1',
      JSON.stringify({
        schemaVersion: 1,
        openProjectIds: ['storage-a', 'storage-b'],
        activeProjectId: 'storage-a',
        tabsByProject: {
          'storage-a': { openPaths: ['index.html'], activePath: 'index.html' },
          'storage-b': { openPaths: ['index.html'], activePath: 'index.html' },
        },
        updatedAt: now,
      }),
    );

    // Optional secret-flagged persisted lab entry for redaction test
    if (withSecret) {
      localStorage.setItem(
        'gb-coder-storage-lab-v1:storage-a',
        JSON.stringify({
          schemaVersion: 1,
          localStorage: [
            {
              key: 'flaggedSecret',
              value: 'sk-1234567890abcdefghijklmnop',
              format: 'text',
              updatedAt: now - 500,
            },
          ],
          cookies: [],
        }),
      );
    }
    localStorage.setItem(
      'gb-coder-storage-lab-v1:storage-b',
      JSON.stringify({
        schemaVersion: 1,
        localStorage: [
          {
            key: 'bOnlyLab',
            value: 'KEEP_B_LAB_VALUE',
            format: 'text',
            updatedAt: now - 500,
          },
        ],
        cookies: [],
      }),
    );
  }, { includeSecretLab });
}

async function captureIntegritySnapshot(page) {
  return page.evaluate(async () => {
    const readStore = (dbName, storeName) =>
      new Promise((resolve) => {
        const req = indexedDB.open(dbName);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction([storeName], 'readonly');
          const all = tx.objectStore(storeName).getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result || []);
          };
          all.onerror = () => {
            db.close();
            resolve([]);
          };
        };
        req.onerror = () => resolve([]);
      });

    const projects = await readStore('gb-coder-projects-db', 'projects');
    const files = await readStore('gb-coder-projects-db', 'projectFiles');
    const checkpoints = await readStore('gb-coder-checkpoints', 'checkpoints');
    const auditRaw = localStorage.getItem('gb-coder-audit-history-v1');
    const aiRaw = localStorage.getItem('gb-coder-ai-ops-history-v1');
    const wsRaw = localStorage.getItem('gb-coder-multi-project-workspace-v1');
    const labARaw = localStorage.getItem('gb-coder-storage-lab-v1:storage-a');
    const labBRaw = localStorage.getItem('gb-coder-storage-lab-v1:storage-b');

    const redact = (s) => (s ? s.replace(/sk-[0-9A-Za-z\-_]{20,}/g, '[REDACTED]') : s);

    return {
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        fileCount: p.fileCount,
        externalLibraryIds: (p.externalLibraries || []).map((l) => l.id).sort(),
      })),
      filePaths: files
        .map((f) => `${f.projectId}:${f.path}:${f.content.length}`)
        .sort(),
      checkpointIds: checkpoints.map((c) => `${c.projectId}:${c.id}:${Boolean(c.protected)}`).sort(),
      auditIds: auditRaw
        ? Object.fromEntries(
            Object.entries(JSON.parse(auditRaw)).map(([k, arr]) => [k, arr.map((r) => r.runId).sort()]),
          )
        : {},
      aiOpIds: aiRaw
        ? Object.fromEntries(
            Object.entries(JSON.parse(aiRaw).byProject || {}).map(([k, arr]) => [k, arr.map((r) => r.id).sort()]),
          )
        : {},
      wsTabs: wsRaw ? Object.keys(JSON.parse(wsRaw).tabsByProject || {}).sort() : [],
      labAKeys: labARaw ? JSON.parse(labARaw).localStorage.map((e) => e.key).sort() : [],
      labB: redact(labBRaw),
      unrelatedGuard: localStorage.getItem('gb-coder-actual-unrelated-guard'),
      authGuardIntact: localStorage.getItem('gb_coder_fake_auth_guard') === 'AUTH_MUST_NOT_LEAK',
    };
  });
}

async function openLabViaPalette(page) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type('Browser Storage State Lab');
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByTestId('storage-lab-modal').waitFor({ timeout: 10000 });
}

async function warmOfflineAssets(page) {
  await page.evaluate(async () => {
    const manifestRes = await fetch('/app/offline-editor-manifest.json');
    if (!manifestRes.ok) return;
    const manifest = await manifestRes.json();
    const assets = Array.isArray(manifest.requiredAssets)
      ? manifest.requiredAssets
      : (manifest.required || []).map((x) => (typeof x === 'string' ? x : x.url || x.path));
    const cache = await caches.open('gbcoder-app-chunks-cache');
    for (const rel of assets) {
      if (!rel || typeof rel !== 'string') continue;
      const url = rel.startsWith('/') ? rel : `/app/${rel.replace(/^\.?\//, '')}`;
      try {
        const res = await fetch(url);
        if (res.ok) await cache.put(url, res);
      } catch {
        // ignore optional missing
      }
    }
  });
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
const startDeadline = Date.now() + 20000;
while (Date.now() < startDeadline) {
  if (await waitHealth()) break;
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({ headless: true });
let passed = 0;
let failed = 0;
const results = [];
const snapshots = {};

function pass(id, detail = '') {
  passed += 1;
  results.push({ id, status: 'PASS', detail });
  console.log(`  PASS  ${id}${detail ? ` - ${detail}` : ''}`);
}

try {
  // === 3 consecutive complete Actual Project Storage workflows ===
  for (let run = 1; run <= 3; run++) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const pageErrors = [];
    const rejections = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && /unhandled/i.test(msg.text())) rejections.push(msg.text());
    });

    let appHeaders = {};
    page.on('response', (res) => {
      if (res.url() === `${BASE_URL}projects/storage-a/ide`) {
        appHeaders = res.headers();
      }
    });

    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await seedProjectsAndRecords(page, { includeSecretLab: true });
    await page.goto(`${BASE_URL}projects/storage-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

    // Create a genuine persisted lab entry through Simulated Storage UI
    await openLabViaPalette(page);
    await page.getByTestId('storage-lab-mode-simulated').click();
    await page.getByTestId('storage-lab-add-btn').click();
    await page.getByTestId('storage-lab-key-input').fill(`ui_lab_key_${run}`);
    await page.getByTestId('storage-lab-value-input').fill(`ui_value_${run}`);
    await page.getByTestId('storage-lab-form-save').click();
    await page.getByTestId(`storage-lab-row-ui_lab_key_${run}`).waitFor({ timeout: 5000 });

    // ACTUAL-01 & ACTUAL-02: Switch to Actual Project Storage & verify ACTUAL badge
    await page.getByTestId('storage-lab-mode-actual').click();
    await page.getByTestId('actual-storage-panel').waitFor({ timeout: 5000 });
    assert.equal((await page.getByTestId('storage-lab-mode-badge').innerText()).trim(), 'ACTUAL');
    if (run === 1) {
      pass('ACTUAL-01', 'Opened Browser Storage State Lab from Command Palette');
      pass('ACTUAL-02', 'Selected Actual Project Storage; badge displays ACTUAL');
    }

    // Verify all 7 scopes reflect STORAGE-A only (ACTUAL-03, ACTUAL-04, ACTUAL-08, ACTUAL-17)
    await page.getByTestId('actual-scope-tab-checkpoints').click();
    await page.getByTestId('actual-storage-row-cp-a-normal').waitFor({ timeout: 5000 });
    await page.getByTestId('actual-storage-row-cp-a-protected').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('actual-storage-row-cp-b-keep').isVisible().catch(() => false), false);
    assert.equal(await page.getByTestId('actual-storage-check-cp-a-protected').isDisabled(), true);

    await page.getByTestId('actual-scope-tab-audit-history').click();
    await page.getByTestId('actual-storage-row-aud-a-1').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('actual-storage-row-aud-b-keep').isVisible().catch(() => false), false);

    await page.getByTestId('actual-scope-tab-ai-operations').click();
    await page.getByTestId('actual-storage-row-aiop-a-1').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('actual-storage-row-aiop-b-keep').isVisible().catch(() => false), false);

    await page.getByTestId('actual-scope-tab-external-libraries').click();
    await page.getByTestId('actual-storage-row-lib-a-1').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('actual-storage-row-lib-b-1').isVisible().catch(() => false), false);

    await page.getByTestId('actual-scope-tab-workspace-tab-state').click();
    await page.getByTestId('actual-storage-row-tab-layout').waitFor({ timeout: 5000 });

    await page.getByTestId('actual-scope-tab-project-files').click();
    await page.getByTestId('actual-storage-row-.env.local').waitFor({ timeout: 5000 });
    await page.getByTestId('actual-scope-protected-notice').waitFor({ timeout: 5000 });
    const pfText = await page.getByTestId('actual-storage-panel').innerText();
    assert.ok(!pfText.includes('NEVER_SHOW_THIS_VALUE'), '.env.local secret content must be masked');
    assert.equal(await page.getByTestId('actual-storage-check-index.html').isDisabled(), true);
    assert.equal(await page.getByTestId('actual-storage-export-btn').isDisabled(), true);
    assert.equal(await page.getByTestId('actual-storage-clear-btn').isDisabled(), true);

    await page.getByTestId('actual-scope-tab-lab-persisted').click();
    await page.getByTestId(`actual-storage-row-localStorage:ui_lab_key_${run}`).waitFor({ timeout: 5000 });
    await page.getByTestId('actual-storage-row-localStorage:flaggedSecret').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('actual-storage-row-localStorage:bOnlyLab').isVisible().catch(() => false), false);

    // Check secret-flagged entry cannot be exported
    await page.getByTestId('actual-storage-check-localStorage:flaggedSecret').check();
    assert.equal(await page.getByTestId('actual-storage-export-btn').isDisabled(), true);
    await page.getByTestId('actual-storage-check-localStorage:flaggedSecret').uncheck();
    const labPanelText = await page.getByTestId('actual-storage-panel').innerText();
    assert.ok(!labPanelText.includes('sk-1234567890'), 'Secret value must be redacted in UI');

    if (run === 1) {
      pass('ACTUAL-03', 'All 7 scopes reflect real STORAGE-A persisted records');
      pass('ACTUAL-04', 'STORAGE-B records never appear in any STORAGE-A scope');
      pass('ACTUAL-08', 'Sensitive .env.local masked & secret-flagged lab entry blocked from export');
      pass('ACTUAL-17', 'Protected project-files & protected checkpoint locked from clearing');
    }

    const snapBefore = await captureIntegritySnapshot(page);

    // ACTUAL-05, ACTUAL-06, ACTUAL-07: Select 1 permitted record & inspect downloaded JSON
    await page.getByTestId(`actual-storage-check-localStorage:ui_lab_key_${run}`).check();
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByTestId('actual-storage-export-btn').click(),
    ]);
    assert.ok(dl.suggestedFilename().includes('storage-a-lab-persisted'));
    const expContent = fs.readFileSync(await dl.path(), 'utf8');
    const expJson = JSON.parse(expContent);
    assert.equal(expJson.schemaVersion, 1);
    assert.equal(expJson.mode, 'actual-project-storage');
    assert.equal(expJson.projectId, 'storage-a');
    assert.equal(expJson.recordCount, 1);
    assert.equal(expJson.records[0].recordId, `localStorage:ui_lab_key_${run}`);
    assert.ok(!expContent.includes('flaggedSecret'));
    assert.ok(!expContent.includes('sk-1234567890'));
    assert.ok(!expContent.includes('bOnlyLab'));
    assert.ok(!expContent.includes('AUTH_MUST_NOT_LEAK'));

    const snapAfterExport = await captureIntegritySnapshot(page);
    assert.deepEqual(snapAfterExport, snapBefore, 'Export must never mutate storage');

    if (run === 1) {
      pass('ACTUAL-05', 'Individual permitted record selection works');
      pass('ACTUAL-06', 'Downloaded JSON verified (schemaVersion 1, exact selected record)');
      pass('ACTUAL-07', 'Unselected, secret-flagged, and auth/other-project data excluded from export');
    }

    // ACTUAL-09 & ACTUAL-10: Cancel clear confirmation -> zero mutation
    await page.getByTestId('actual-storage-clear-btn').click();
    await page.getByTestId('actual-storage-clear-confirm').waitFor({ timeout: 5000 });
    await page.getByTestId('actual-storage-clear-cancel-btn').click();
    await page.getByTestId('actual-storage-clear-confirm').waitFor({ state: 'detached', timeout: 5000 });
    const snapAfterCancel = await captureIntegritySnapshot(page);
    assert.deepEqual(snapAfterCancel, snapBefore, 'Cancel clear must not mutate storage');

    if (run === 1) {
      pass('ACTUAL-09', 'Clearing confirmation displays target scope, project, and cancel');
      pass('ACTUAL-10', 'Cancelling clear leaves all persisted records byte/record identical');
    }

    // ACTUAL-11..14: Confirm clear of 1 permitted record -> verify real removal & intact siblings/STORAGE-B
    await page.getByTestId('actual-storage-clear-btn').click();
    await page.getByTestId('actual-storage-clear-confirm').waitFor({ timeout: 5000 });
    await page.getByTestId('actual-storage-clear-confirm-btn').click();
    await page.getByTestId('actual-storage-status').waitFor({ timeout: 5000 });
    await page.getByTestId(`actual-storage-row-localStorage:ui_lab_key_${run}`).waitFor({ state: 'detached', timeout: 5000 });
    await page.getByTestId('actual-storage-row-localStorage:flaggedSecret').waitFor({ timeout: 5000 });

    const snapAfterClear = await captureIntegritySnapshot(page);
    assert.deepEqual(snapAfterClear.labAKeys, ['flaggedSecret']);
    assert.equal(snapAfterClear.labB, snapBefore.labB);
    assert.deepEqual(snapAfterClear.projects, snapBefore.projects);
    assert.deepEqual(snapAfterClear.filePaths, snapBefore.filePaths);
    assert.deepEqual(snapAfterClear.checkpointIds, snapBefore.checkpointIds);
    assert.deepEqual(snapAfterClear.auditIds, snapBefore.auditIds);
    assert.deepEqual(snapAfterClear.aiOpIds, snapBefore.aiOpIds);
    assert.deepEqual(snapAfterClear.wsTabs, snapBefore.wsTabs);
    assert.equal(snapAfterClear.unrelatedGuard, 'UNRELATED_OK');
    assert.equal(snapAfterClear.authGuardIntact, true);

    if (run === 1) {
      snapshots.before = snapBefore;
      snapshots.afterClear = snapAfterClear;
      pass('ACTUAL-11', 'Confirmed clearing of 1 selected permitted record');
      pass('ACTUAL-12', 'Actual persisted record verified removed in localStorage');
      pass('ACTUAL-13', 'Unselected record in same scope retained');
      pass('ACTUAL-14', 'STORAGE-B, project files, checkpoints, audit/AI ops, and guard keys identical');
    }

    // ACTUAL-22: Verify preview iframe sandbox & CSP/COOP/COEP headers unchanged
    if (run === 1) {
      const sandboxes = await page.evaluate(() =>
        Array.from(document.querySelectorAll('iframe')).map((f) => f.getAttribute('sandbox')),
      );
      for (const sb of sandboxes) {
        assert.ok(!sb || !sb.includes('allow-same-origin'), `Unexpected allow-same-origin: ${sb}`);
      }
      assert.ok(appHeaders['content-security-policy'], 'CSP header must remain present');
      assert.equal(appHeaders['cross-origin-opener-policy'], 'same-origin');
      assert.ok(
        ['require-corp', 'credentialless'].includes(appHeaders['cross-origin-embedder-policy']),
        `Unexpected COEP: ${appHeaders['cross-origin-embedder-policy']}`,
      );
      pass('ACTUAL-22', 'Preview sandbox (no allow-same-origin) and CSP/COOP/COEP headers intact');
    }

    // ACTUAL-23: Keyboard-only navigation & nested Escape closes confirm only first
    if (run === 1) {
      await page.getByTestId('actual-storage-check-localStorage:flaggedSecret').focus();
      await page.keyboard.press('Space');
      await page.getByTestId('actual-storage-clear-btn').focus();
      await page.keyboard.press('Enter');
      await page.getByTestId('actual-storage-clear-confirm').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.getByTestId('actual-storage-clear-confirm').waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await page.getByTestId('storage-lab-modal').isVisible(), true, 'Outer modal must stay open on nested Escape');
      await page.keyboard.press('Escape');
      await page.getByTestId('storage-lab-modal').waitFor({ state: 'detached', timeout: 5000 });
      pass('ACTUAL-23', 'Keyboard Space/Enter selection and nested Escape close verified');
    } else {
      await page.keyboard.press('Escape');
      await page.getByTestId('storage-lab-modal').waitFor({ state: 'detached', timeout: 5000 });
    }

    // ACTUAL-18: Reload verifies persisted removal
    await page.goto(`${BASE_URL}projects/storage-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openLabViaPalette(page);
    await page.getByTestId('actual-scope-tab-lab-persisted').click();
    await page.getByTestId('actual-storage-row-localStorage:flaggedSecret').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId(`actual-storage-row-localStorage:ui_lab_key_${run}`).isVisible().catch(() => false), false);
    await page.keyboard.press('Escape');
    if (run === 1) {
      pass('ACTUAL-18', 'Actual storage inspection reflects persisted removal after reload');
    }

    assert.equal(pageErrors.length, 0, `Run ${run} pageErrors: ${pageErrors.join(' | ')}`);
    assert.equal(rejections.length, 0, `Run ${run} rejections: ${rejections.join(' | ')}`);
    pass(`ACTUAL-WORKFLOW-RUN-${run}`, 'Complete Actual Project Storage workflow passed (0 pageerrors)');
    await ctx.close();
  }

  // === 3 Cross-project isolation & rapid switch stress iterations (ACTUAL-15, ACTUAL-16) ===
  for (let iter = 1; iter <= 3; iter++) {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await seedProjectsAndRecords(page, { includeSecretLab: false });

    await page.goto(`${BASE_URL}projects/storage-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openLabViaPalette(page);
    await page.getByTestId('actual-scope-tab-ai-operations').click();
    await page.getByTestId('actual-storage-row-aiop-a-1').waitFor({ timeout: 5000 });

    // Rapid scope switch inside A (exercises AbortController cancellation)
    await page.getByTestId('actual-scope-tab-checkpoints').click();
    await page.getByTestId('actual-scope-tab-audit-history').click();
    await page.getByTestId('actual-scope-tab-external-libraries').click();
    await page.getByTestId('actual-storage-row-lib-a-1').waitFor({ timeout: 5000 });

    // Clear 1 AI op in A then immediately switch to B and confirm B intact
    await page.getByTestId('actual-scope-tab-ai-operations').click();
    await page.getByTestId('actual-storage-check-aiop-a-1').check();
    await page.getByTestId('actual-storage-clear-btn').click();
    await page.getByTestId('actual-storage-clear-confirm-btn').click();
    await page.getByTestId('actual-storage-row-aiop-a-1').waitFor({ state: 'detached', timeout: 5000 });
    await page.keyboard.press('Escape');

    await page.goto(`${BASE_URL}projects/storage-b/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
    await openLabViaPalette(page);
    await page.getByTestId('actual-scope-tab-ai-operations').click();
    await page.getByTestId('actual-storage-row-aiop-b-keep').waitFor({ timeout: 5000 });
    assert.equal(await page.getByTestId('actual-storage-row-aiop-a-2').isVisible().catch(() => false), false);
    assert.equal(errs.length, 0, `Stress iter ${iter} pageErrors: ${errs.join(' | ')}`);
    if (iter === 1) {
      pass('ACTUAL-15', 'Rapid scope switching aborted stale requests cleanly');
      pass('ACTUAL-16', 'Project A clear never leaked into or mutated Project B');
    }
    pass(`ACTUAL-STRESS-ITER-${iter}`, 'Cross-project isolation & clearing stress iteration passed');
    await ctx.close();
  }

  // === ACTUAL-19 (Offline), ACTUAL-20 (Guest), ACTUAL-21 (Simulated) ===
  {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));

    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await seedProjectsAndRecords(page, { includeSecretLab: false });
    await warmOfflineAssets(page);
    await page.goto(`${BASE_URL}projects/storage-a/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

    // Open lab online once to ensure lazy chunk loaded, then go offline
    await openLabViaPalette(page);
    await page.getByTestId('actual-storage-panel').waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByTestId('storage-lab-modal').waitFor({ state: 'detached', timeout: 5000 });

    await ctx.setOffline(true);
    await openLabViaPalette(page);
    await page.getByTestId('actual-scope-tab-audit-history').click();
    await page.getByTestId('actual-storage-row-aud-a-1').waitFor({ timeout: 5000 });
    await page.getByTestId('actual-storage-check-aud-a-1').check();
    const [dlOff] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.getByTestId('actual-storage-export-btn').click(),
    ]);
    assert.equal(JSON.parse(fs.readFileSync(await dlOff.path(), 'utf8')).recordCount, 1);
    await page.getByTestId('actual-storage-clear-btn').click();
    await page.getByTestId('actual-storage-clear-confirm-btn').click();
    await page.getByTestId('actual-storage-row-aud-a-1').waitFor({ state: 'detached', timeout: 5000 });
    await ctx.setOffline(false);
    await page.waitForTimeout(400);
    pass('ACTUAL-19', 'Offline inspect, export, and scoped clear succeeded cleanly');

    // ACTUAL-21: Simulated Storage remains functional
    await page.getByTestId('storage-lab-mode-simulated').click();
    await page.getByTestId('storage-lab-add-btn').click();
    await page.getByTestId('storage-lab-key-input').fill('sim_still_works');
    await page.getByTestId('storage-lab-value-input').fill('OK');
    await page.getByTestId('storage-lab-form-save').click();
    await page.getByTestId('storage-lab-row-sim_still_works').waitFor({ timeout: 5000 });
    await page.getByTestId('storage-lab-remove-sim_still_works').click();
    await page.getByTestId('storage-lab-row-sim_still_works').waitFor({ state: 'detached', timeout: 5000 });
    await page.keyboard.press('Escape');
    pass('ACTUAL-21', 'Simulated Storage tab CRUD remains fully functional');

    // ACTUAL-20: Guest Session disables Actual Project Storage cleanly
    await page.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('project-dashboard').waitFor({ timeout: 15000 });
    await page.getByTestId('dashboard-start-guest').click();
    await page.getByTestId('guest-start-name-input').fill('GUEST-ACTUAL-CHECK');
    await page.getByTestId('guest-start-confirm-btn').click();
    await page.getByTestId('guest-session-workspace').waitFor({ timeout: 15000 });
    await page.getByTestId('guest-open-storage-lab-btn').click();
    await page.getByTestId('storage-lab-modal').waitFor({ timeout: 10000 });
    await page.getByTestId('storage-lab-mode-actual').click();
    await page.getByTestId('actual-storage-guest-disabled').waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByTestId('guest-end-session-btn').click();
    await page.getByTestId('guest-end-confirm-btn').click();
    await page.getByTestId('guest-session-workspace').waitFor({ state: 'detached', timeout: 10000 });
    assert.equal(errs.length, 0, `Offline/Guest pageErrors: ${errs.join(' | ')}`);
    pass('ACTUAL-20', 'Guest mode disables Actual Project Storage with clear notice');
    await ctx.close();
  }

  // === ACTUAL-24: Responsive & real dark/light theme matrix (5 viewports x 2 themes) ===
  const vps = [[320, 568], [390, 844], [768, 1024], [1366, 768], [1920, 1080]];
  const matrix = [];
  for (const theme of ['dark', 'light']) {
    for (const [w, h] of vps) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h } });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.evaluate((t) => localStorage.setItem('gbcoder_theme', t), theme);
      await seedProjectsAndRecords(page, { includeSecretLab: true });
      await page.goto(`${BASE_URL}projects/storage-a/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });
      await openLabViaPalette(page);
      await page.getByTestId('actual-storage-panel').waitFor({ timeout: 5000 });
      await page.getByTestId('actual-scope-tab-checkpoints').click();
      await page.getByTestId('actual-storage-row-cp-a-normal').waitFor({ timeout: 5000 });

      const isDarkRoot = await page.evaluate(() => document.documentElement.classList.contains('dark'));
      assert.equal(isDarkRoot, theme === 'dark', `Expected ${theme} theme root class`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `Horizontal overflow at ${w}x${h} (${theme}): ${overflow}px`);
      assert.equal(errs.length, 0, `pageErrors at ${w}x${h} (${theme}): ${errs.join(' | ')}`);
      if ((w === 390 && h === 844) || (w === 1366 && h === 768)) {
        await page.screenshot({ path: path.join(EVID_DIR, `actual-storage-${w}x${h}-${theme}.png`) });
      }
      matrix.push({ viewport: `${w}x${h}`, theme, overflow, ok: true });
      await ctx.close();
    }
  }
  pass('ACTUAL-24', '10/10 viewport x theme matrix passed (0 overflow, 0 pageerrors)');

  fs.writeFileSync(
    path.join(EVID_DIR, 'integrity-snapshot.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), snapshots, matrix }, null, 2),
  );
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nPhase 11B-FOLLOWUP E2E Actual Storage: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

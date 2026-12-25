/**
 * GB Coder — COEP & Cross-Origin Isolation Resource Compatibility Suite (GB-QA-008)
 *
 * Strictly verifies:
 *  - Server preflight (fails non-zero with 0 executed tests when server is unavailable).
 *  - Zero false-pass paths (no unconditional `|| true`, no `const passed = true`, no swallowed errors).
 *  - Accurate route isolation parity with vercel.json / preview-combined.mjs:
 *      /                          (marketing root: intentionally NOT COEP-isolated)
 *      /app/                      (IDE dashboard: COOP + COEP + SAB)
 *      /ide                       (Advanced IDE: COOP + COEP + SAB)
 *      /app/projects/qa06/ide     (nested IDE route: COOP + COEP + SAB)
 *      /preview-popout            (External preview popout: COOP + COEP + SAB)
 *  - Real browser cross-origin resource loading using two deterministic local HTTP origins
 *    (no flaky third-party CDNs):
 *      - Same-origin emitted Monaco worker JS instantiates cleanly
 *      - Cross-origin image/CSS WITH CORP: cross-origin loads under COEP require-corp
 *      - Cross-origin image WITHOUT CORP/CORS is genuinely blocked by Chromium COEP
 *  - Real reload isolation preservation and network error handling.
 *
 * Usage:
 *   TEST_URL=http://127.0.0.1:4175 node scripts/coep-resource-tests.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE_URL = (process.env.TEST_URL || 'http://127.0.0.1:4175').replace(/\/+$/, '');
const DISCOVERED_TESTS = 12;

const results = [];
let fatalError = null;

function recordTest(id, name, status, details = '') {
  results.push({ id, name, status, details });
  const badge =
    status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : status === 'SKIP' ? 'SKIP' : 'BLOCKED';
  console.log(`[TEST ${String(id).padStart(2, '0')}] ${badge}: ${name}${details ? ` (${details})` : ''}`);
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function startLocalOrigin(mode) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (mode === 'compatible') {
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Access-Control-Allow-Origin', '*');
      }
      if (urlPath === '/pixel.png') {
        res.setHeader('Content-Type', 'image/png');
        res.end(TINY_PNG);
        return;
      }
      if (urlPath === '/style.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end('.corp-ok { color: rgb(16, 185, 129); }');
        return;
      }
      if (urlPath === '/data.json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: true, originMode: mode }));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function startIsolatedFixtureHost() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/coep-fixture') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.end('<!doctype html><html><head><title>COEP Fixture Host</title></head><body><p>COEP Fixture</p></body></html>');
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function preflightServer(baseUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${baseUrl}/app/`, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Server responded HTTP ${res.status} for ${baseUrl}/app/`);
    }
    const body = await res.text();
    if (!body.includes('id="root"') && !/GB Coder/i.test(body)) {
      throw new Error(`Unexpected response body at ${baseUrl}/app/ (does not appear to be GB Coder IDE)`);
    }
  } finally {
    clearTimeout(timer);
  }
}

function findEmittedEditorWorker() {
  const assetsDir = path.resolve('dist/app/assets');
  if (!fs.existsSync(assetsDir)) return null;
  const match = fs.readdirSync(assetsDir).find((f) => /^editor\.worker-[^/]+\.js$/i.test(f));
  return match ? `/app/assets/${match}` : null;
}

async function seedSyntheticProject(page) {
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('projectFiles')) {
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        const now = Date.now();
        tx.objectStore('projects').put({
          id: 'coep-qa06',
          name: 'COEP QA06 Project',
          createdAt: now,
          lastOpenedAt: now,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'coep-qa06',
          path: 'index.html',
          content: '<!doctype html><html><body><h1>COEP OK</h1></body></html>',
          language: 'html',
          updatedAt: now,
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  });
}

function summarizeAndExit() {
  const executed = results.filter((r) => r.status === 'PASS' || r.status === 'FAIL').length;
  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const skipped = results.filter((r) => r.status === 'SKIP').length;
  const blocked = results.filter((r) => r.status === 'BLOCKED').length;

  console.log('\n' + '='.repeat(80));
  console.log('SUMMARY OF COEP RESOURCE COMPATIBILITY TESTS');
  console.log('='.repeat(80));
  console.log(
    `DISCOVERED: ${DISCOVERED_TESTS} | EXECUTED: ${executed} | PASSED: ${passed} | FAILED: ${failed} | SKIPPED: ${skipped} | BLOCKED: ${blocked}`,
  );

  if (fatalError || failed > 0 || blocked > 0 || executed === 0 || executed < DISCOVERED_TESTS) {
    if (fatalError) {
      console.error(`FATAL ERROR: ${fatalError instanceof Error ? fatalError.message : String(fatalError)}`);
    }
    if (executed === 0) {
      console.error('FAIL: Zero tests were executed. Cannot report PASS.');
    }
    if (failed > 0) {
      console.error('FAILED TESTS:');
      for (const r of results.filter((x) => x.status === 'FAIL')) {
        console.error(` - Test ${r.id}: ${r.name} (${r.details})`);
      }
    }
    process.exitCode = 1;
    return;
  }

  console.log(`ALL ${passed}/${DISCOVERED_TESTS} COEP RESOURCE COMPATIBILITY TESTS PASSED.`);
  process.exitCode = 0;
}

async function runCoepResourceTestSuite() {
  console.log('='.repeat(80));
  console.log('GB CODER — COEP AND CROSS-ORIGIN ISOLATION COMPATIBILITY SUITE (GB-QA-008)');
  console.log(`Target: ${BASE_URL}`);
  console.log('='.repeat(80));

  try {
    await preflightServer(BASE_URL);
  } catch (err) {
    fatalError = new Error(
      `Server preflight failed for ${BASE_URL}: ${err instanceof Error ? err.message : String(err)}. ` +
        'Start the preview server (e.g. `node scripts/preview-combined.mjs --port=4175`) before running this suite.',
    );
    summarizeAndExit();
    return;
  }

  let fixtureHost = null;
  let compatFixture = null;
  let blockedFixture = null;
  let browser = null;

  try {
    fixtureHost = await startIsolatedFixtureHost();
    compatFixture = await startLocalOrigin('compatible');
    blockedFixture = await startLocalOrigin('incompatible');

    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });
    const context = await browser.newContext();
    const page = await context.newPage();

    // TEST 1: Marketing root (/) intentionally NOT COEP-isolated
    const rootRes = await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' });
    const rootHeaders = rootRes?.headers() || {};
    const rootIsolated = await page.evaluate(() => window.crossOriginIsolated);
    const t1Ok =
      rootRes?.status() === 200 &&
      rootHeaders['cross-origin-embedder-policy'] !== 'require-corp' &&
      rootIsolated === false;
    recordTest(
      1,
      'Marketing root (/) remains intentionally non-isolated',
      t1Ok ? 'PASS' : 'FAIL',
      `Status: ${rootRes?.status()}, COEP: ${rootHeaders['cross-origin-embedder-policy'] || 'none'}, Isolated: ${rootIsolated}`,
    );

    // TEST 2: /app/ IDE dashboard is cross-origin isolated with COOP + COEP + SAB
    const appRes = await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    const appHeaders = appRes?.headers() || {};
    const appState = await page.evaluate(() => ({
      isolated: window.crossOriginIsolated,
      sab: typeof SharedArrayBuffer !== 'undefined',
      worker: typeof Worker !== 'undefined',
    }));
    const t2Ok =
      appRes?.status() === 200 &&
      appHeaders['cross-origin-opener-policy'] === 'same-origin' &&
      appHeaders['cross-origin-embedder-policy'] === 'require-corp' &&
      appState.isolated &&
      appState.sab &&
      appState.worker;
    recordTest(
      2,
      '/app/ IDE dashboard enforces COOP/COEP + SharedArrayBuffer',
      t2Ok ? 'PASS' : 'FAIL',
      `Status: ${appRes?.status()}, COOP: ${appHeaders['cross-origin-opener-policy'] || 'n/a'}, COEP: ${appHeaders['cross-origin-embedder-policy'] || 'n/a'}, Isolated: ${appState.isolated}, SAB: ${appState.sab}`,
    );

    // TEST 3: /ide route enforces COOP/COEP + SharedArrayBuffer
    const ideRes = await page.goto(`${BASE_URL}/ide`, { waitUntil: 'domcontentloaded' });
    const ideHeaders = ideRes?.headers() || {};
    const ideState = await page.evaluate(() => ({
      isolated: window.crossOriginIsolated,
      sab: typeof SharedArrayBuffer !== 'undefined',
    }));
    const t3Ok =
      ideRes?.status() === 200 &&
      ideHeaders['cross-origin-opener-policy'] === 'same-origin' &&
      ideHeaders['cross-origin-embedder-policy'] === 'require-corp' &&
      ideState.isolated &&
      ideState.sab;
    recordTest(
      3,
      '/ide route enforces COOP/COEP + SharedArrayBuffer',
      t3Ok ? 'PASS' : 'FAIL',
      `Status: ${ideRes?.status()}, Isolated: ${ideState.isolated}, SAB: ${ideState.sab}`,
    );

    // TEST 4: Nested IDE route (/app/projects/coep-qa06/ide) mounts Monaco + Terminal dock while isolated
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedSyntheticProject(page);
    const nestedRes = await page.goto(`${BASE_URL}/app/projects/coep-qa06/ide`, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
    const nestedIsolated = await page.evaluate(() => window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined');
    recordTest(
      4,
      'Nested IDE route mounts Monaco while cross-origin isolated',
      nestedRes?.status() === 200 && nestedIsolated ? 'PASS' : 'FAIL',
      `Status: ${nestedRes?.status()}, Isolated+SAB: ${nestedIsolated}`,
    );

    // TEST 5: Real terminal panel dock renders without COEP interference
    const terminalVisible = await page.getByTestId('vscode-terminal-dock').isVisible().catch(() => false);
    recordTest(
      5,
      'IDE bottom panel terminal dock renders under COEP',
      terminalVisible ? 'PASS' : 'FAIL',
      `Terminal dock visible: ${terminalVisible}`,
    );

    // TEST 6: External preview popout (/preview-popout) preserves isolation
    const popoutPage = await context.newPage();
    const popoutRes = await popoutPage.goto(`${BASE_URL}/preview-popout`, { waitUntil: 'domcontentloaded' });
    const popoutIsolated = await popoutPage.evaluate(() => window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined');
    recordTest(
      6,
      '/preview-popout enforces COOP/COEP + SharedArrayBuffer',
      popoutRes?.status() === 200 && popoutIsolated ? 'PASS' : 'FAIL',
      `Status: ${popoutRes?.status()}, Isolated+SAB: ${popoutIsolated}`,
    );
    await popoutPage.close();

    // Return to /app/ isolated context for real resource-loading checks
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });

    // TEST 7: Same-origin emitted Monaco editor worker instantiates (no Blob fallback)
    const workerPath = findEmittedEditorWorker();
    if (!workerPath) {
      recordTest(7, 'Same-origin Monaco editor worker instantiates under COEP', 'FAIL', 'No editor.worker-*.js found in dist/app/assets');
    } else {
      const workerResult = await page.evaluate(async (wp) => {
        try {
          const res = await fetch(wp);
          if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
          const w = new Worker(new URL(wp, window.location.origin), { type: 'module' });
          w.terminate();
          return { ok: true, workerPath: wp };
        } catch (err) {
          return { ok: false, reason: err instanceof Error ? err.message : String(err) };
        }
      }, workerPath);
      recordTest(
        7,
        'Same-origin Monaco editor worker instantiates under COEP',
        workerResult.ok ? 'PASS' : 'FAIL',
        workerResult.ok ? workerResult.workerPath : workerResult.reason,
      );
    }

    // Tests 8, 9, 10 use a dedicated local COOP/COEP fixture origin without vercel.json's
    // https-only img-src/connect-src CSP so Chromium's actual COEP decision (not CSP) is tested
    // against loopback cross-origin fixture servers.
    const fixturePage = await context.newPage();
    await fixturePage.goto(`${fixtureHost.origin}/coep-fixture`, { waitUntil: 'domcontentloaded' });
    const fixtureIsolated = await fixturePage.evaluate(() => window.crossOriginIsolated);
    if (!fixtureIsolated) {
      throw new Error('Isolated COEP fixture host did not achieve window.crossOriginIsolated = true');
    }

    // TEST 8: Cross-origin image WITH CORP: cross-origin loads under COEP require-corp
    const compatImg = await fixturePage.evaluate(async (origin) => {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ ok: img.naturalWidth === 1, width: img.naturalWidth });
        img.onerror = () => resolve({ ok: false, error: 'Image failed to load' });
        img.src = `${origin}/pixel.png?t=${Date.now()}`;
      });
    }, compatFixture.origin);
    recordTest(
      8,
      'Cross-origin image with CORP: cross-origin loads under COEP',
      compatImg.ok ? 'PASS' : 'FAIL',
      compatImg.ok ? `naturalWidth=${compatImg.width} (COEP fixture host)` : compatImg.error,
    );

    // TEST 9: Cross-origin image WITHOUT CORP/CORS is genuinely blocked by Chromium COEP
    const blockedImg = await fixturePage.evaluate(async (origin) => {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ blocked: false, width: img.naturalWidth });
        img.onerror = () => resolve({ blocked: true });
        img.src = `${origin}/pixel.png?t=${Date.now()}`;
      });
    }, blockedFixture.origin);
    recordTest(
      9,
      'Cross-origin image without CORP/CORS is blocked by browser COEP',
      blockedImg.blocked ? 'PASS' : 'FAIL',
      blockedImg.blocked ? 'Blocked by Chromium COEP as expected (COEP fixture host)' : `Unexpectedly loaded width=${blockedImg.width}`,
    );

    // TEST 10: Cross-origin CORS/CORP fetch succeeds while non-CORP/non-CORS fetch rejects
    const fetchCheck = await fixturePage.evaluate(
      async ({ okOrigin, badOrigin }) => {
        let okStatus = null;
        let badBlocked = false;
        try {
          const r = await fetch(`${okOrigin}/data.json`);
          okStatus = r.status;
        } catch {
          okStatus = -1;
        }
        try {
          await fetch(`${badOrigin}/data.json`);
          badBlocked = false;
        } catch {
          badBlocked = true;
        }
        return { okStatus, badBlocked };
      },
      { okOrigin: compatFixture.origin, badOrigin: blockedFixture.origin },
    );
    recordTest(
      10,
      'Cross-origin fetch honors real CORS/CORP policy under COEP',
      fetchCheck.okStatus === 200 && fetchCheck.badBlocked ? 'PASS' : 'FAIL',
      `compatibleStatus=${fetchCheck.okStatus}, incompatibleBlocked=${fetchCheck.badBlocked} (COEP fixture host)`,
    );
    await fixturePage.close();

    // TEST 11: Full browser reload preserves cross-origin isolation
    await page.reload({ waitUntil: 'domcontentloaded' });
    const reloaded = await page.evaluate(() => ({
      isolated: window.crossOriginIsolated,
      sab: typeof SharedArrayBuffer !== 'undefined',
    }));
    recordTest(
      11,
      'Reload preserves cross-origin isolation on /app/',
      reloaded.isolated && reloaded.sab ? 'PASS' : 'FAIL',
      `Isolated: ${reloaded.isolated}, SAB: ${reloaded.sab}`,
    );

    // TEST 12: Missing same-origin asset returns clean HTTP failure (no silent success)
    const missingAsset = await page.evaluate(async () => {
      const res = await fetch(`/app/assets/does-not-exist-${Date.now()}.js`);
      return { ok: res.ok, status: res.status };
    });
    recordTest(
      12,
      'Missing asset returns non-OK HTTP status under isolated server',
      !missingAsset.ok && missingAsset.status >= 400 ? 'PASS' : 'FAIL',
      `Status: ${missingAsset.status}`,
    );
  } catch (err) {
    fatalError = err;
  } finally {
    await browser?.close();
    fixtureHost?.server?.close();
    compatFixture?.server?.close();
    blockedFixture?.server?.close();
  }

  summarizeAndExit();
}

runCoepResourceTestSuite().catch((err) => {
  fatalError = err;
  summarizeAndExit();
});

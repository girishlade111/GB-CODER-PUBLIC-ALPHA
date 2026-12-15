/**
 * Phase 13.1 — Real Remote Template Delivery Verification (COOP/COEP, No Interception)
 *
 * Exercises built `dist/` via scripts/preview-combined.mjs with real COOP/COEP
 * headers (`Cross-Origin-Embedder-Policy: require-corp`) in a fresh Chromium
 * profile with zero route interception and zero cached archives.
 *
 * Verifies:
 * 1. Real COOP/COEP isolation (`window.crossOriginIsolated === true`).
 * 2. Corrected runtime verification labels in NewProjectModal (`svelte-js` Verified, `react-ts` Experimental).
 * 3. Representative remote frontend template (`svelte-js`) downloads from the published
 *    pinned commit on `raw.githubusercontent.com`, passes SHA-256 & size integrity checks,
 *    creates a local project with extracted files, caches in IndexedDB, and opens in the IDE.
 *
 * Run with: node scripts/e2e-phase13-1-remote-delivery.mjs
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const PREVIEW_PORT = 4197;
const BASE_URL = `http://localhost:${PREVIEW_PORT}`;
const EXPECTED_SHA = '7fece3857adc1df1b496eb01bab22451e83217c4';
const EXPECTED_ARCHIVE_URL = `https://raw.githubusercontent.com/girishlade111/GB-CODER-TEMPLATES/${EXPECTED_SHA}/dist/templates/svelte-js/1.0.0/svelte-js.zip`;

function startPreviewServer() {
  return spawn('node', ['scripts/preview-combined.mjs', `--port=${PREVIEW_PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
}

async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-remote-p13-1-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 13.1] Preview server ready on ${BASE_URL}`);

  const headerRes = await fetch(`${BASE_URL}/app/projects`);
  const coop = headerRes.headers.get('cross-origin-opener-policy');
  const coep = headerRes.headers.get('cross-origin-embedder-policy');
  assert.equal(coop, 'same-origin', `Expected COOP same-origin, got ${coop}`);
  assert.equal(coep, 'require-corp', `Expected COEP require-corp, got ${coep}`);
  console.log('[Phase 13.1] Verified server headers:', { coop, coep });

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: 'chromium',
    args: [
      '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });

  const page = context.pages()[0] || (await context.newPage());
  const pageErrors = [];
  const coepOrCorsConsoleErrors = [];
  const remoteResponses = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (/COEP|COOP|CORS|Cross-Origin|NotSameOrigin|ERR_BLOCKED_BY_RESPONSE/i.test(text)) {
        coepOrCorsConsoleErrors.push(text);
      }
    }
  });
  page.on('response', (res) => {
    const url = res.url();
    if (
      url.includes('raw.githubusercontent.com') ||
      url.includes('cdn.jsdelivr.net') ||
      url.includes('github.io/GB-CODER-TEMPLATES')
    ) {
      remoteResponses.push({
        url,
        status: res.status(),
        acao: res.headers()['access-control-allow-origin'] || null,
        corp: res.headers()['cross-origin-resource-policy'] || null,
      });
    }
  });

  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  const coi = await page.evaluate(() => ({
    crossOriginIsolated: window.crossOriginIsolated,
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
  }));
  assert.ok(coi.crossOriginIsolated, 'window.crossOriginIsolated must be true');
  assert.ok(coi.sharedArrayBuffer, 'SharedArrayBuffer must be available');

  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();
  await page.getByTestId('new-project-modal').waitFor({ state: 'visible', timeout: 15000 });

  // Verify corrected runtime labels: react-ts should show Experimental (not Verified)
  const searchInput = page.getByTestId('new-project-starter-search');
  await searchInput.fill('react-ts');
  const reactTsCard = page.getByTestId('new-project-template-react-ts');
  await reactTsCard.waitFor({ state: 'visible', timeout: 10000 });
  const reactTsText = await reactTsCard.innerText();
  assert.ok(reactTsText.includes('Experimental'), `Expected react-ts card to show Experimental, got: ${reactTsText}`);
  assert.ok(!/\bVerified\b/.test(reactTsText), `Expected react-ts card NOT to claim Verified, got: ${reactTsText}`);

  // Select representative verified remote frontend template: svelte-js
  await page.getByTestId('new-project-name').fill('Remote Svelte 5 Verification');
  await searchInput.fill('svelte-js');
  const svelteCard = page.getByTestId('new-project-template-svelte-js');
  await svelteCard.waitFor({ state: 'visible', timeout: 10000 });
  const svelteText = await svelteCard.innerText();
  assert.ok(svelteText.includes('Verified'), `Expected svelte-js card to show Verified, got: ${svelteText}`);
  await svelteCard.click();

  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 45000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 30000 });

  const matchedZip = remoteResponses.find((r) => r.url === EXPECTED_ARCHIVE_URL);
  assert.ok(
    matchedZip,
    `Expected real network request to ${EXPECTED_ARCHIVE_URL}; observed: ${JSON.stringify(remoteResponses)}`,
  );
  assert.equal(matchedZip.status, 200, `Expected HTTP 200 from ${EXPECTED_ARCHIVE_URL}, got ${matchedZip.status}`);
  assert.equal(matchedZip.acao, '*', `Expected ACAO: *, got ${matchedZip.acao}`);
  assert.equal(matchedZip.corp, 'cross-origin', `Expected CORP: cross-origin, got ${matchedZip.corp}`);

  // Verify extracted project files persisted in local IndexedDB & visible in IDE
  await page.waitForFunction(
    () => document.body.innerText.includes('App.svelte') || document.body.innerText.includes('package.json'),
    undefined,
    { timeout: 15000 },
  );

  const idbCheck = await page.evaluate(async () => {
    const readStore = (dbName, storeName) =>
      new Promise((resolve) => {
        const req = indexedDB.open(dbName);
        req.onerror = () => resolve([]);
        req.onupgradeneeded = () => {
          req.transaction?.abort();
          resolve([]);
        };
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            db.close();
            resolve([]);
            return;
          }
          const tx = db.transaction(storeName, 'readonly');
          const store = tx.objectStore(storeName);
          const getAll = store.getAll();
          getAll.onsuccess = () => {
            db.close();
            resolve(getAll.result || []);
          };
          getAll.onerror = () => {
            db.close();
            resolve([]);
          };
        };
      });

    const cachedArchives = await readStore('gb-coder-template-cache-v1', 'archives');
    const projects = await readStore('gb-coder-projects-db', 'projects');
    const files = await readStore('gb-coder-projects-db', 'projectFiles');
    return {
      cachedArchiveCount: cachedArchives.length,
      cachedIds: cachedArchives.map((a) => `${a.templateId}@${a.version}:${a.sha256}`),
      projectCount: projects.length,
      projectNames: projects.map((p) => p.name),
      filePaths: files.map((f) => f.path).sort(),
    };
  });

  console.log('[Phase 13.1] Browser IndexedDB state:', idbCheck);
  assert.equal(idbCheck.cachedArchiveCount, 1, 'Expected 1 verified archive cached in IndexedDB');
  assert.ok(
    idbCheck.cachedIds[0]?.startsWith('svelte-js@1.0.0:1f6df6b7c29586d4ce9e31714915bc7384df0f2b5f9d46d0ef832ca91e672d5d'),
    `Expected exact verified SHA-256 in cache, got ${idbCheck.cachedIds[0]}`,
  );
  assert.ok(idbCheck.projectNames.includes('Remote Svelte 5 Verification'), 'Created project must be saved locally');
  assert.ok(idbCheck.filePaths.includes('package.json'), 'Extracted package.json must exist in project');
  assert.ok(idbCheck.filePaths.includes('src/App.svelte'), 'Extracted src/App.svelte must exist in project');
  assert.ok(idbCheck.filePaths.includes('LICENSE'), 'Extracted LICENSE must exist in project');

  assert.equal(coepOrCorsConsoleErrors.length, 0, `COEP/CORS errors: ${coepOrCorsConsoleErrors.join(' | ')}`);
  assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(' | ')}`);
  console.log('[Phase 13.1] Real remote delivery + integrity + IDE verification PASSED:', matchedZip);
} finally {
  if (context) await context.close().catch(() => {});
  if (process.platform === 'win32' && previewProc.pid) {
    spawn('taskkill', ['/pid', String(previewProc.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    previewProc.kill();
  }
  try {
    rmSync(userDataDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

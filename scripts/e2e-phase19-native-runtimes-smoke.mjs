/**
 * Phase 19 Focused Browser Smoke Test — Pyodide, PHP WASM, WordPress Playground & jq WASM
 * Exercises real remote ZIP delivery, IDE editing/persistence, cancellation, error handling,
 * project switching cleanup, and unsupported-runtime isolation inside Chromium with COOP/COEP.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PREVIEW_PORT = 4203;
const BASE_URL = `http://localhost:${PREVIEW_PORT}`;

function startPreviewServer() {
  const proc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PREVIEW_PORT), '--strictPort'],
    { cwd: process.cwd(), stdio: 'ignore', env: { ...process.env } },
  );
  return proc;
}

function stopPreviewServer(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try {
      proc.kill('SIGKILL');
    } catch {}
  }
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/app/`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Preview server did not respond at ${url} within ${timeoutMs}ms`);
}

async function createNativeProject(page, starterId, projectName, expectedBadge) {
  await page.evaluate(() => {
    try {
      localStorage.removeItem('gbcoder_autosave_current');
    } catch {}
  });
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId('dashboard-new-project').click();

  await page.getByTestId('new-project-name').fill(projectName);
  const nativeTab = page.getByTestId('starter-category-Native Languages');
  await nativeTab.waitFor({ state: 'visible', timeout: 10000 });
  await nativeTab.click();

  await page.getByTestId('new-project-starter-search').fill(starterId);
  const card = page.getByTestId(`new-project-template-${starterId}`);
  await card.waitFor({ state: 'visible', timeout: 10000 });
  const cardText = await card.innerText();
  assert.ok(cardText.includes(expectedBadge), `Expected "${expectedBadge}" badge on ${starterId}, got: ${cardText}`);
  await card.click();
  await page.getByTestId('new-project-create').click();
  await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 90000 });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 60000 });
  await page.getByTestId('native-runtime-preview').waitFor({ state: 'visible', timeout: 30000 });
}

async function replaceActiveMonacoContent(page, code) {
  await page.locator('.monaco-editor .view-lines').first().waitFor({ state: 'visible', timeout: 15000 });
  await page.waitForTimeout(300);
  await page.locator('.monaco-editor .view-lines').first().click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(code);
  await page.keyboard.press('ControlOrMeta+s');
  await page.waitForTimeout(800);
}

const previewProc = startPreviewServer();
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-smoke-p19-'));
let context;

try {
  await waitForServer(BASE_URL);
  console.log(`[Phase 19 E2E] Preview server ready on ${BASE_URL}`);

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
    channel: 'chromium',
    args: [
      '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
      '--no-sandbox',
      '--disable-dev-shm-usage',
    ],
  });
  const page = context.pages()[0] || (await context.newPage());
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[Browser Console Error]', m.text());
  });

  const remoteZipRequests = [];
  page.on('response', (res) => {
    const url = res.url();
    if (res.status() >= 400 && !url.includes('favicon')) {
      console.error(`[HTTP ${res.status()}]`, url);
    }
    if (url.includes('GB-CODER-TEMPLATES') && url.endsWith('.zip')) {
      remoteZipRequests.push({ url, status: res.status() });
    }
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
  const isIsolated = await page.evaluate(() => window.crossOriginIsolated);
  assert.equal(isIsolated, true, 'App must remain crossOriginIsolated (COOP + COEP)');

  // 1. Python Pyodide: genuine execution, error traceback, cancellation, edit & reload persistence
  await createNativeProject(page, 'python-starter', 'Smoke Python WASM', 'WASM Sandbox');
  const stdoutLoc = page.getByTestId('native-stdout');
  try {
    await stdoutLoc.waitFor({ state: 'visible', timeout: 120000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      snap: window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.(),
      stage: document.querySelector('[data-testid="native-stage-label"]')?.textContent,
      errBox: document.querySelector('[data-testid="native-error-box"]')?.textContent,
      stderr: document.querySelector('[data-testid="native-stderr"]')?.textContent,
    }));
    console.error('[Phase 19 E2E] Python timeout diag:', JSON.stringify(diag, null, 2));
    throw err;
  }
  const pyOut = await stdoutLoc.innerText();
  assert.ok(pyOut.includes('Python Runtime: 3.12') && pyOut.includes('parse-ast'), `Unexpected Python output: ${pyOut}`);
  const xtermText = await page.evaluate(() => document.querySelector('.xterm-rows')?.innerText || '');
  assert.ok(!xtermText.includes('npm install') && !xtermText.includes('VITE '), 'Must not spawn WebContainer npm/dev');

  // Test Python exception capture
  const mainPyNode = page.locator('[data-testid="tree-file"][data-path="main.py"]');
  if (!(await mainPyNode.isVisible().catch(() => false))) {
    const explorerBtn = page.getByRole('button', { name: 'Explorer' }).first();
    if (await explorerBtn.isVisible().catch(() => false)) {
      await explorerBtn.click();
    }
  }
  await mainPyNode.waitFor({ state: 'visible', timeout: 10000 });
  await mainPyNode.click();
  await replaceActiveMonacoContent(page, 'raise RuntimeError("P19_PY_TRACEBACK_TEST")\n');
  await page.getByTestId('native-run-btn').click();
  try {
    await page.getByTestId('native-stderr').waitFor({ state: 'visible', timeout: 15000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      snap: window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.(),
      editorVal: document.querySelector('.monaco-editor')?.textContent?.slice(0, 120),
    }));
    console.error('[Phase 19 E2E] Py stderr diag:', JSON.stringify(diag, null, 2));
    throw err;
  }
  const pyErr = await page.getByTestId('native-stderr').innerText();
  assert.ok(pyErr.includes('RuntimeError: P19_PY_TRACEBACK_TEST'), `Expected Python traceback, got: ${pyErr}`);

  // Test Python cancellation on infinite loop
  await replaceActiveMonacoContent(page, 'while True:\n    pass\n');
  await page.getByTestId('native-run-btn').click();
  const stopBtn = page.getByTestId('native-cancel-btn');
  await stopBtn.waitFor({ state: 'visible', timeout: 5000 });
  await stopBtn.click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="native-stage-label"]')?.textContent?.includes('cancelled'),
    null,
    { timeout: 10000 },
  );

  // Test valid edit + reload persistence (deterministic Node-side bounded polling)
  await replaceActiveMonacoContent(page, 'print("P19_PYTHON_RELOAD_PERSISTED")\n');
  const persistDeadline = Date.now() + 15000;
  let persisted = false;
  let lastPersistDiag = null;
  while (Date.now() < persistDeadline) {
    const res = await page.evaluate(async () => {
      try {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const rows = await new Promise((resolve, reject) => {
          const tx = db.transaction('projectFiles', 'readonly');
          const req = tx.objectStore('projectFiles').getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
        db.close();
        const ok = rows.some(
          (row) =>
            typeof row?.content === 'string' &&
            row.content.includes('P19_PYTHON_RELOAD_PERSISTED') &&
            !row.content.includes('while True'),
        );
        return { ok, count: rows.length, error: null };
      } catch (err) {
        return { ok: false, count: -1, error: String(err) };
      }
    });
    lastPersistDiag = res;
    if (res.ok) {
      persisted = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.equal(
    persisted,
    true,
    `Timed out waiting for P19_PYTHON_RELOAD_PERSISTED in IndexedDB (last=${JSON.stringify(lastPersistDiag)})`,
  );
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByTestId('native-runtime-preview').waitFor({ state: 'visible', timeout: 60000 });
  try {
    await page.getByTestId('native-stdout').waitFor({ state: 'visible', timeout: 120000 });
  } catch (err) {
    const diag = await page.evaluate(async () => {
      let idbMain = null;
      try {
        const db = await new Promise((resolve, reject) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const rows = await new Promise((resolve, reject) => {
          const tx = db.transaction('projectFiles', 'readonly');
          const req = tx.objectStore('projectFiles').getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
        db.close();
        idbMain = rows.find((r) => r?.path === 'main.py')?.content ?? null;
      } catch (e) {
        idbMain = String(e);
      }
      return {
        snap: window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.(),
        stage: document.querySelector('[data-testid="native-stage-label"]')?.textContent,
        errBox: document.querySelector('[data-testid="native-error-box"]')?.textContent,
        idbMain,
      };
    });
    console.error('[Phase 19 E2E] Py reload diag:', JSON.stringify(diag, null, 2));
    throw err;
  }
  const reloadedPyOut = await page.getByTestId('native-stdout').innerText();
  assert.ok(reloadedPyOut.includes('P19_PYTHON_RELOAD_PERSISTED'), `Expected persisted Python output, got: ${reloadedPyOut}`);
  console.log('[Phase 19 E2E] 1/5 Python Pyodide execution, error traceback, cancel, and reload persistence PASSED.');

  // 2. PHP multi-file + SQLite + HTML POST form
  await createNativeProject(page, 'php-multi-file', 'Smoke PHP SQLite', 'WASM Sandbox');
  const phpIframe = page.frameLocator('[data-testid="native-preview-iframe"]');
  try {
    await phpIframe.locator('h1').waitFor({ state: 'visible', timeout: 30000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      snap: window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.(),
      hasIframe: Boolean(document.querySelector('[data-testid="native-preview-iframe"]')),
      srcdocLen: document.querySelector('[data-testid="native-preview-iframe"]')?.getAttribute('srcdoc')?.length || 0,
      srcdocHead: document.querySelector('[data-testid="native-preview-iframe"]')?.getAttribute('srcdoc')?.slice(0, 400),
      errBox: document.querySelector('[data-testid="native-error-box"]')?.textContent,
    }));
    console.error('[Phase 19 E2E] PHP timeout diag:', JSON.stringify(diag, null, 2));
    throw err;
  }
  const phpHeading = await phpIframe.locator('h1').innerText();
  assert.ok(phpHeading.includes('Workspace Notes'), `Unexpected PHP heading: ${phpHeading}`);
  await phpIframe.locator('input[name="title"]').fill('Phase 19 Form Note');
  await phpIframe.locator('button:has-text("Save via PHP POST")').click();
  await page.waitForFunction(
    () => {
      const iframe = document.querySelector('[data-testid="native-preview-iframe"]');
      return iframe?.getAttribute('srcdoc')?.includes('Phase 19 Form Note');
    },
    null,
    { timeout: 15000 },
  );
  console.log('[Phase 19 E2E] 2/5 PHP 8.3 WASM + SQLite + POST form round-trip PASSED.');

  // 3. WordPress Playground (6.7 + SQLite + custom plugin & REST route)
  await createNativeProject(page, 'wordpress-playground', 'Smoke WordPress Playground', 'Experimental');
  const wpIframe = page.frameLocator('[data-testid="native-preview-iframe"]');
  try {
    await wpIframe.locator('.gb-status-card').waitFor({ state: 'visible', timeout: 90000 });
  } catch (err) {
    const diag = await page.evaluate(() => ({
      snap: window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.(),
      stage: document.querySelector('[data-testid="native-stage-label"]')?.textContent,
      errBox: document.querySelector('[data-testid="native-error-box"]')?.textContent,
      srcdocHead: document.querySelector('[data-testid="native-preview-iframe"]')?.getAttribute('srcdoc')?.slice(0, 600),
    }));
    console.error('[Phase 19 E2E] WP timeout diag:', JSON.stringify(diag, null, 2));
    throw err;
  }
  const wpCard = await wpIframe.locator('.gb-status-card').innerText();
  assert.ok(wpCard.includes('WordPress') && wpCard.includes('PHP 8.3'), `Unexpected WP status card: ${wpCard}`);
  await page.getByRole('button', { name: '/wp-login.php' }).click();
  await wpIframe.locator('input#user_login').waitFor({ state: 'visible', timeout: 25000 });
  console.log('[Phase 19 E2E] 3/5 WordPress Playground SQLite + custom plugin + wp-login.php PASSED.');

  // 4. jq WASM (authentic jq transformation + real jq syntax error)
  await createNativeProject(page, 'jq-wasm-starter', 'Smoke jq WASM', 'WASM Sandbox');
  await page.getByTestId('native-stdout').waitFor({ state: 'visible', timeout: 30000 });
  const jqOut = await page.getByTestId('native-stdout').innerText();
  assert.ok(jqOut.includes('"total_services": 5') && jqOut.includes('avg_latency_ms'), `Unexpected jq output: ${jqOut}`);
  await page.getByTestId('native-jq-filter-input').fill('.[invalid_filter');
  await page.getByTestId('native-run-btn').click();
  await page.getByTestId('native-stderr').waitFor({ state: 'visible', timeout: 10000 });
  const jqErr = await page.getByTestId('native-stderr').innerText();
  assert.ok(jqErr.length > 0, 'Expected real jq syntax error in stderr');
  console.log('[Phase 19 E2E] 4/5 jq 1.8.2 WASM query + real jq syntax error PASSED.');

  // 5. Untrusted imported Python gate -> Trust & Run consent -> Unsupported Django edit-only project
  await page.evaluate(async () => {
    localStorage.removeItem('gbcoder_autosave_current');
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
    const now = Date.now();
    tx.objectStore('projects').put({
      id: 'p19-untrusted-py',
      name: 'Untrusted Python Repo',
      createdAt: now,
      lastOpenedAt: now,
      editorStyle: 'vscode',
      projectType: 'plain',
      trustLevel: 'untrusted',
      fileCount: 1,
    });
    tx.objectStore('projectFiles').put({
      projectId: 'p19-untrusted-py',
      path: 'main.py',
      content: 'print("P19_UNTRUSTED_AFTER_CONSENT")',
      language: 'javascript',
    });
    tx.objectStore('projects').put({
      id: 'p19-unsupported-django',
      name: 'Unsupported Django Repo',
      createdAt: now,
      lastOpenedAt: now,
      editorStyle: 'vscode',
      projectType: 'plain',
      fileCount: 2,
    });
    tx.objectStore('projectFiles').put({
      projectId: 'p19-unsupported-django',
      path: 'main.py',
      content: 'from django.http import HttpResponse\nprint("not browser safe")',
      language: 'javascript',
    });
    tx.objectStore('projectFiles').put({
      projectId: 'p19-unsupported-django',
      path: 'requirements.txt',
      content: 'django==5.0\npsycopg2-binary\n',
      language: 'javascript',
    });
    await new Promise((res) => {
      tx.oncomplete = res;
    });
  });

  await page.goto(`${BASE_URL}/app/projects/p19-untrusted-py/ide`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('native-runtime-trust-gate').waitFor({ state: 'visible', timeout: 20000 });
  assert.equal(await page.getByTestId('native-stdout').count(), 0, 'Untrusted native project must not execute automatically');
  await page.getByTestId('native-review-trust-btn').click();
  await page.getByRole('button', { name: 'Trust & Run' }).click();
  await page.getByTestId('native-stdout').waitFor({ state: 'visible', timeout: 60000 });
  const consentedPyOut = await page.getByTestId('native-stdout').innerText();
  assert.ok(consentedPyOut.includes('P19_UNTRUSTED_AFTER_CONSENT'), `Expected Python output after consent, got: ${consentedPyOut}`);

  // Switch to unsupported Django/psycopg2 repo and verify cleanup + zero WASM/npm auto-exec
  await page.evaluate(() => {
    localStorage.removeItem('gbcoder_autosave_current');
  });
  await page.goto(`${BASE_URL}/app/projects/p19-unsupported-django/ide`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 30000 });
  await page.waitForTimeout(1500);
  assert.equal(await page.getByTestId('native-runtime-preview').count(), 0, 'Unsupported Django repo must stay edit-only');
  const snapUnsupported = await page.evaluate(() => window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.());
  assert.equal(snapUnsupported?.status, 'idle', 'Switching to unsupported repo must dispose active native worker');

  // Switch back to dashboard and check final cleanup + network counts
  await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 15000 });
  const snapAfterLeave = await page.evaluate(() => window.__GBCODER_NATIVE_RUNTIME__?.getSnapshot?.() ?? null);
  assert.ok(!snapAfterLeave || snapAfterLeave.status === 'idle', 'Dashboard must not keep any active native worker');

  assert.equal(remoteZipRequests.length, 4, `Expected 4 remote ZIP downloads, got ${remoteZipRequests.length}`);
  assert.ok(remoteZipRequests.every((r) => r.status === 200), 'Every remote ZIP request must return 200');
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);

  console.log('[Phase 19 E2E] 5/5 Untrusted trust gate, unsupported-runtime handling, disposal, and ZIP checks PASSED.');
} finally {
  if (context) await context.close().catch(() => {});
  stopPreviewServer(previewProc);
  if (existsSync(userDataDir)) rmSync(userDataDir, { recursive: true, force: true });
}

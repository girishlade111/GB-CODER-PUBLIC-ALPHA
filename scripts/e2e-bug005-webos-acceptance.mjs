/**
 * BUG-005 Real Chromium + WebContainer Acceptance Suite
 *
 * Uses the real downloaded WebOS repository folder (outside the repo tree)
 * via GB Coder's actual local folder upload UI (`webkitdirectory` FileList).
 * Never touches the owner's browser profile, Desktop folder, or GitHub repo.
 * Creates zero report/screenshot/evidence files.
 *
 * Run with: node scripts/e2e-bug005-webos-acceptance.mjs
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4220', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const WEBOS_REF_DIR =
  process.env.WEBOS_REF_DIR ||
  'C:\\Users\\Girish Lade\\AppData\\Local\\Temp\\gb-coder-webos-ref\\girishlade111-webos-0d381cb';

const CRITICAL_PATHS = [
  'index.html',
  'docs/index.html',
  'package.json',
  'vite.config.ts',
  'tsconfig.json',
  'src/main.tsx',
  'src/App.tsx',
  'src/index.css',
  'public/icon.svg',
  'public/manifest.json',
  'src/shell/Desktop.tsx',
  'src/shell/Dock.tsx',
  'src/shell/MenuBar.tsx',
];

function sha256(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function sha256File(fullPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
}

function walkDiskFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkDiskFiles(full, rel));
    else out.push({ rel, full });
  }
  return out;
}

function loadDefaultStarterConstants() {
  const bundleOut = path.join(os.tmpdir(), 'gb-bug005-starters.mjs');
  buildSync({
    stdin: {
      contents: `
        export { DEFAULT_STARTER_HTML, DEFAULT_STARTER_CSS, DEFAULT_STARTER_JS } from './src/services/templates/starters/defaultWebStarter.ts';
        export { FileSyncCoordinator } from './src/services/webcontainer/fileSyncCoordinator.ts';
      `,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundleOut,
    logLevel: 'error',
  });
  return import(pathToFileURL(bundleOut).href);
}

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startServer() {
  if (await healthOk()) return null;
  const child = spawn('node', ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  try {
    child.kill('SIGTERM');
  } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissToasts(page) {
  const offlineToast = page.locator('[data-testid="pwa-offline-ready"]');
  if (await offlineToast.isVisible({ timeout: 300 }).catch(() => false)) {
    await offlineToast.locator('button').first().click().catch(() => {});
  }
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 500 }).catch(() => false)) {
    const discard = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function readIdbProject(page, projectId) {
  return page.evaluate(
    (id) =>
      new Promise((resolve) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
          let record = null;
          const files = [];
          const recReq = tx.objectStore('projects').get(id);
          recReq.onsuccess = () => {
            record = recReq.result ?? null;
          };
          const idx = tx.objectStore('projectFiles').index('projectId');
          const filesReq = idx.getAll(IDBKeyRange.only(id));
          filesReq.onsuccess = () => {
            for (const f of filesReq.result || []) files.push(f);
          };
          tx.oncomplete = () => resolve({ record, files });
          tx.onerror = () => resolve({ record: null, files: [] });
        };
        req.onerror = () => resolve({ record: null, files: [] });
      }),
    projectId,
  );
}

async function cloneCorruptedProject(page, sourceId, newId, { starterHtml, starterCss, starterJs }) {
  return page.evaluate(
    ({ srcId, dstId, html, css, js }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const pStore = tx.objectStore('projects');
          const fStore = tx.objectStore('projectFiles');
          const getRec = pStore.get(srcId);
          getRec.onsuccess = () => {
            const rec = getRec.result;
            if (!rec) return reject(new Error('Source project missing for clone'));
            const getFiles = fStore.index('projectId').getAll(IDBKeyRange.only(srcId));
            getFiles.onsuccess = () => {
              const now = Date.now();
              const nextFiles = (getFiles.result || []).map((f) => {
                if (f.path === 'index.html') return { ...f, projectId: dstId, content: html };
                if (f.path === 'README.md') {
                  return {
                    ...f,
                    projectId: dstId,
                    content: `${f.content}\n\nUSER_CUSTOM_EDIT_KEEP_ME\n`,
                  };
                }
                return { ...f, projectId: dstId };
              });
              nextFiles.push({ projectId: dstId, path: 'style.css', language: 'css', content: css });
              nextFiles.push({ projectId: dstId, path: 'script.js', language: 'javascript', content: js });
              pStore.put({
                ...rec,
                id: dstId,
                name: 'webos-corrupt-copy',
                fileCount: nextFiles.length,
                lastOpenedAt: now,
              });
              for (const f of nextFiles) fStore.put(f);
            };
          };
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { srcId: sourceId, dstId: newId, html: starterHtml, css: starterCss, js: starterJs },
  );
}

async function seedStaticStarterProject(page, id, { starterHtml, starterCss, starterJs }) {
  return page.evaluate(
    ({ pid, html, css, js }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({
            id: pid,
            name: 'legit-static-starter',
            projectType: 'plain',
            editorStyle: 'vscode',
            fileCount: 3,
            createdAt: now,
            lastOpenedAt: now,
          });
          tx.objectStore('projectFiles').put({ projectId: pid, path: 'index.html', language: 'html', content: html });
          tx.objectStore('projectFiles').put({ projectId: pid, path: 'style.css', language: 'css', content: css });
          tx.objectStore('projectFiles').put({ projectId: pid, path: 'script.js', language: 'javascript', content: js });
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { pid: id, html: starterHtml, css: starterCss, js: starterJs },
  );
}

async function countCheckpoints(page, projectId) {
  return page.evaluate(
    (pid) =>
      new Promise((resolve) => {
        const req = indexedDB.open('gb-coder-checkpoints', 1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('checkpoints')) return resolve(0);
          const tx = db.transaction(['checkpoints'], 'readonly');
          const store = tx.objectStore('checkpoints');
          const q = store.getAll();
          q.onsuccess = () => resolve((q.result || []).filter((r) => r.projectId === pid).length);
          q.onerror = () => resolve(0);
        };
        req.onerror = () => resolve(0);
      }),
    projectId,
  );
}

async function readTerminalTail(page) {
  return page.evaluate(() => {
    const xterm = document.querySelector('.xterm-rows');
    if (xterm) return (xterm.textContent || '').slice(-1200);
    const body = document.body.innerText || '';
    const idx = body.indexOf('TERMINAL');
    return idx >= 0 ? body.slice(idx, idx + 1200) : '';
  });
}

async function waitForWebContainerAndPreview(page, label) {
  const startBtn = page.locator('[data-testid="loader-start-server-btn"]');
  if (await startBtn.isVisible({ timeout: 10000 }).catch(() => false)) {
    await startBtn.click();
  }
  await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), {
    timeout: 120000,
  });
  console.log(`  [${label}] WebContainer booted; waiting for dev server & preview iframe...`);

  const iframeSel = '[data-testid="preview-iframe"]';
  const start = Date.now();
  const maxWaitMs = 240000;
  let lastLog = 0;
  while (Date.now() - start < maxWaitMs) {
    const visible = await page.locator(iframeSel).isVisible().catch(() => false);
    if (visible) {
      const src = await page.locator(iframeSel).first().getAttribute('src').catch(() => null);
      if (src && !src.startsWith('about:')) {
        console.log(`  [${label}] Preview iframe live: src=${src} (${Math.round((Date.now() - start) / 1000)}s)`);
        return src;
      }
    }
    if (Date.now() - lastLog > 20000) {
      lastLog = Date.now();
      const tail = await readTerminalTail(page);
      console.log(`  [${label}] Still waiting (${Math.round((Date.now() - start) / 1000)}s). Terminal tail: ${JSON.stringify(tail.slice(-260))}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const tail = await readTerminalTail(page);
  throw new Error(`[${label}] Timed out waiting for preview iframe after ${maxWaitMs}ms. Terminal tail: ${tail}`);
}

async function main() {
  assert.ok(fs.existsSync(WEBOS_REF_DIR), `WebOS reference folder not found: ${WEBOS_REF_DIR}`);
  const { DEFAULT_STARTER_HTML, DEFAULT_STARTER_CSS, DEFAULT_STARTER_JS } =
    await loadDefaultStarterConstants();

  const diskFiles = walkDiskFiles(WEBOS_REF_DIR);
  const diskHashes = {};
  for (const rel of CRITICAL_PATHS) {
    const full = path.join(WEBOS_REF_DIR, rel);
    assert.ok(fs.existsSync(full), `Missing critical reference file: ${rel}`);
    diskHashes[rel] = sha256File(full);
  }
  console.log(`REFERENCE_FOLDER=${WEBOS_REF_DIR}`);
  console.log(`REFERENCE_DISK_FILE_COUNT=${diskFiles.length}`);

  let server = null;
  let browser = null;
  let webosRuntimeOutcome = 'NOT_STARTED';

  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    page.on('console', (msg) => {
      const text = msg.text();
      if (msg.type() === 'error' || text.includes('Dropped stale syncFile') || text.includes('FileSyncCoordinator')) {
        console.log(`  [BROWSER:${msg.type()}] ${text.slice(0, 260)}`);
      }
    });

    // =========================================================================
    // SCENARIO A: REAL DESKTOP FOLDER IMPORT
    // =========================================================================
    console.log('\n=== SCENARIO A: REAL WEBOS DESKTOP FOLDER IMPORT ===');
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await dismissToasts(page);

    const createBtn = page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first();
    await createBtn.waitFor({ state: 'visible', timeout: 20000 });
    await createBtn.click();

    await page.locator('[data-testid="new-project-tab-upload"]').click();
    const folderInput = page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]');
    await folderInput.setInputFiles(WEBOS_REF_DIR);

    // Wait for ImportReviewModal and verify detection + file list before confirming
    const confirmBtn = page.locator('[data-testid="confirm-import"]');
    await confirmBtn.waitFor({ state: 'visible', timeout: 30000 });
    const reviewText = await page.locator('div.fixed').first().innerText().catch(() => '');
    console.log(`  ImportReviewModal React detected=${/react/i.test(reviewText)}`);
    await confirmBtn.click();

    // Wait for IDE route to open with projectId
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);

    const match = page.url().match(/\/app\/projects\/([^/]+)\/ide/);
    assert.ok(match, `Expected project ID in URL, got ${page.url()}`);
    const importedProjectId = match[1];
    console.log(`  IMPORTED_PROJECT_ID=${importedProjectId}`);

    // Verify zero contamination warning banner on healthy imported WebOS
    await page.waitForTimeout(800);
    const healthyBannerVisible = await page
      .locator('[data-testid="project-recovery-banner"]')
      .isVisible()
      .catch(() => false);
    assert.equal(healthyBannerVisible, false, 'Healthy imported WebOS must NOT trigger recovery warning');
    console.log('  PASS: No false-positive recovery banner on freshly imported WebOS');

    // Read persisted IndexedDB state & compare every critical hash
    const persisted = await readIdbProject(page, importedProjectId);
    assert.ok(persisted.record, 'Imported project record missing in IndexedDB');
    assert.equal(persisted.record.projectType, 'react', `Expected react projectType, got ${persisted.record.projectType}`);
    assert.equal(persisted.record.entry, 'src/main.tsx', `Expected entry src/main.tsx, got ${persisted.record.entry}`);
    assert.equal(persisted.record.importSource?.provider, 'local', 'Expected local import provenance');
    const idbByPath = new Map(persisted.files.map((f) => [f.path, f.content]));
    console.log(`  IDB_FILE_COUNT=${persisted.files.length} (disk=${diskFiles.length})`);
    assert.equal(idbByPath.has('style.css'), false, 'Default style.css must NOT be injected');
    assert.equal(idbByPath.has('styles.css'), false, 'Default styles.css must NOT be injected');
    assert.equal(idbByPath.has('script.js'), false, 'Default script.js must NOT be injected');
    assert.equal(idbByPath.has('.nojekyll'), true, 'Intentional empty .nojekyll file should be preserved');
    for (const rel of CRITICAL_PATHS) {
      assert.ok(idbByPath.has(rel), `IDB missing critical file: ${rel}`);
      const idbHash = sha256(idbByPath.get(rel));
      assert.equal(idbHash, diskHashes[rel], `IDB hash mismatch for ${rel}: ${idbHash} !== ${diskHashes[rel]}`);
      console.log(`  HASH_MATCH[DISK->IDB] ${rel}=${idbHash.slice(0, 12)}`);
    }
    assert.notEqual(
      sha256(idbByPath.get('docs/index.html')),
      sha256(idbByPath.get('index.html')),
      'docs/index.html must remain separate from root index.html',
    );

    // Boot real WebContainer & Vite v8 dev server
    let realFrame = null;
    try {
      const iframeSrc = await waitForWebContainerAndPreview(page, 'SCENARIO-A');
      const vfsHashes = await page.evaluate(async (paths) => {
        const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
        const out = {};
        for (const p of paths) {
          out[p] = await wc.fs.readFile(p, 'utf-8');
        }
        return out;
      }, CRITICAL_PATHS);

      for (const rel of CRITICAL_PATHS) {
        const vfsHash = sha256(vfsHashes[rel]);
        assert.equal(vfsHash, diskHashes[rel], `WebContainer VFS hash mismatch for ${rel}`);
        console.log(`  HASH_MATCH[IDB->VFS] ${rel}=${vfsHash.slice(0, 12)}`);
      }
      assert.equal(vfsHashes['index.html'].includes('Welcome to GB Coder'), false);

      // Inspect rendered real WebOS preview iframe
      const iframeEl = await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 15000 });
      realFrame = await iframeEl.contentFrame();
      assert.ok(realFrame, 'Preview iframe contentFrame unavailable');

      // Wait for Vite to finish serving root document past WebContainer relay bootstrap
      let viteServedHtml = '';
      const serveDeadline = Date.now() + 45000;
      while (Date.now() < serveDeadline) {
        viteServedHtml = await realFrame
          .evaluate(() => fetch('/').then((r) => r.text()).catch((e) => `FETCH_ERR:${e}`))
          .catch((e) => `FRAME_ERR:${e}`);
        if (viteServedHtml.includes('id="root"') || viteServedHtml.includes('Welcome to GB Coder')) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      const frameUrlNow = realFrame.url();
      const frameBodySample = await realFrame
        .evaluate(() => (document.body?.innerText || '').slice(0, 300))
        .catch(() => '');
      console.log(`  VITE_FRAME_URL=${frameUrlNow}`);
      console.log(`  VITE_SERVED_SAMPLE=${JSON.stringify(viteServedHtml.slice(0, 350))}`);
      console.log(`  VITE_BODY_SAMPLE=${JSON.stringify(frameBodySample)}`);
      console.log(`  VITE_SERVED_HAS_ROOT=${viteServedHtml.includes('id="root"')}`);
      console.log(`  VITE_SERVED_HAS_MAIN_TSX=${viteServedHtml.includes('/src/main.tsx')}`);
      console.log(`  VITE_SERVED_HAS_STARTER=${viteServedHtml.includes('Welcome to GB Coder')}`);
      assert.equal(viteServedHtml.includes('Welcome to GB Coder'), false, 'Vite MUST NOT serve GB Coder starter');
      assert.ok(viteServedHtml.includes('id="root"'), 'Vite must serve WebOS root #root');

      // Wait past WebOS BootScreen (~3.3s + buffer) into Desktop
      await realFrame.waitForSelector('button[title="Spotlight Search (Cmd+Space)"]', { timeout: 25000 });
      const desktopCheck = await realFrame.evaluate(() => {
        const bodyText = document.body.innerText || '';
        const title = document.title;
        const cssApplied = document.styleSheets.length > 0;
        return {
          title,
          cssApplied,
          styleSheetCount: document.styleSheets.length,
          hasWelcomeStarter:
            bodyText.includes('Welcome to GB Coder') ||
            bodyText.includes('Instant Preview') ||
            bodyText.includes('Start Building'),
          bodyLen: bodyText.trim().length,
          hasSpotlight: Boolean(document.querySelector('button[title="Spotlight Search (Cmd+Space)"]')),
          hasControlCenter: Boolean(document.querySelector('button[title="Control Center"]')),
          hasWifi: Boolean(document.querySelector('button[title="Wi-Fi"]')),
        };
      });
      console.log(`  WEBOS_DESKTOP_CHECK=${JSON.stringify(desktopCheck)}`);
      assert.equal(desktopCheck.hasWelcomeStarter, false, 'Welcome to GB Coder must be absent');
      assert.equal(desktopCheck.cssApplied, true, 'WebOS stylesheets must be loaded');

      // Interaction 1: Control Center toggle (available in both desktop and compact preview widths)
      await realFrame.locator('button[title="Control Center"]').click({ force: true });
      await realFrame.waitForSelector('text=Sound', { timeout: 5000 });
      console.log('  PASS: WebOS Interaction 1 (Control Center opened)');
      await realFrame.locator('button[title="Control Center"]').click({ force: true });

      // Interaction 2: Spotlight Search open and live calculation
      await realFrame.locator('button[title="Spotlight Search (Cmd+Space)"]').click({ force: true });
      const spotInput = realFrame.locator('input[placeholder*="Spotlight"], input[type="text"]').first();
      await spotInput.waitFor({ state: 'visible', timeout: 5000 });
      await spotInput.fill('2+2');
      await realFrame.waitForSelector('text=Calculation: 2+2', { timeout: 5000 });
      console.log('  PASS: WebOS Interaction 2 (Spotlight Search calculated 2+2)');
      await spotInput.press('Escape');

      webosRuntimeOutcome = `PASS (iframe=${iframeSrc})`;

      // =========================================================================
      // SCENARIO D: REAL EDITING CONTINUITY (reversible edit to src/shell/ControlCenter.tsx)
      // =========================================================================
      console.log('\n=== SCENARIO D: REAL EDITING CONTINUITY ===');
      const originalCC = idbByPath.get('src/shell/ControlCenter.tsx');
      assert.ok(originalCC.includes('>Sound</span>'), 'Expected Sound label in ControlCenter.tsx');
      const editedCC = originalCC.replace('>Sound</span>', '>Sound HMR-OK</span>');

      // Update through real editor (Quick Open -> Monaco -> Ctrl+S)
      await page.locator('[aria-label="Quick Open / Command Search"]').click();
      await page.waitForTimeout(300);
      await page.keyboard.type('ControlCenter.tsx', { delay: 10 });
      await page.waitForTimeout(400);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.monaco-editor', { timeout: 10000 });
      await page.waitForTimeout(500);

      await page.evaluate((nextText) => {
        const models = window.monaco?.editor?.getModels?.() || [];
        const model = models.find((m) => m.uri.toString().includes('ControlCenter.tsx'));
        if (!model) throw new Error('ControlCenter.tsx Monaco model not found');
        model.setValue(nextText);
      }, editedCC);
      await page.locator('.monaco-editor .view-lines').first().click();
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(2000);

      const idbAfterEdit = (await readIdbProject(page, importedProjectId)).files.find((f) => f.path === 'src/shell/ControlCenter.tsx')?.content;
      assert.ok(idbAfterEdit?.includes('HMR-OK'), 'IDB must persist ControlCenter.tsx edit');
      const vfsAfterEdit = await page.evaluate(() =>
        window.__GBCODER_WEBCONTAINER_INSTANCE__.fs.readFile('src/shell/ControlCenter.tsx', 'utf-8'),
      );
      assert.ok(vfsAfterEdit.includes('HMR-OK'), 'WebContainer VFS must receive ControlCenter.tsx edit');

      // Wait for HMR in live iframe (ensure Control Center popover is open)
      let hmrSeen = false;
      const hmrDeadline = Date.now() + 25000;
      while (Date.now() < hmrDeadline) {
        const txt = await realFrame.evaluate(() => document.body.innerText || '').catch(() => '');
        if (txt.includes('HMR-OK')) {
          hmrSeen = true;
          break;
        }
        if (!txt.includes('Sound')) {
          await realFrame.locator('button[title="Control Center"]').click({ force: true }).catch(() => {});
        }
        await new Promise((r) => setTimeout(r, 800));
      }
      assert.equal(hmrSeen, true, 'Expected live Vite HMR update for ControlCenter.tsx');
      console.log('  PASS: Editor -> IDB -> WebContainer VFS -> HMR verified on src/shell/ControlCenter.tsx');

      // Restore original ControlCenter.tsx and verify restored hash
      await page.evaluate((origText) => {
        const models = window.monaco?.editor?.getModels?.() || [];
        const model = models.find((m) => m.uri.toString().includes('ControlCenter.tsx'));
        if (model) model.setValue(origText);
      }, originalCC);
      await page.locator('.monaco-editor .view-lines').first().click();
      await page.keyboard.press('Control+s');
      await page.waitForTimeout(2000);
      const restoredIdb = (await readIdbProject(page, importedProjectId)).files.find((f) => f.path === 'src/shell/ControlCenter.tsx')?.content;
      assert.equal(sha256(restoredIdb), sha256(originalCC), 'Restored ControlCenter.tsx hash must match original');
      console.log('  PASS: Restored src/shell/ControlCenter.tsx back to original hash');
    } catch (runtimeErr) {
      webosRuntimeOutcome = `BLOCKED_OR_FAILED: ${runtimeErr instanceof Error ? runtimeErr.message : String(runtimeErr)}`;
      console.error(`  [SCENARIO A/D RUNTIME] ${webosRuntimeOutcome}`);
    }

    // =========================================================================
    // SCENARIO B: EXISTING CORRUPTED PROJECT RECOVERY
    // =========================================================================
    console.log('\n=== SCENARIO B: CORRUPTED PROJECT RECOVERY ===');
    const corruptId = `webos-corrupt-${Date.now().toString(36)}`;
    await cloneCorruptedProject(page, importedProjectId, corruptId, {
      starterHtml: DEFAULT_STARTER_HTML,
      starterCss: DEFAULT_STARTER_CSS,
      starterJs: DEFAULT_STARTER_JS,
    });

    await page.goto(`${BASE_URL}/app/projects/${corruptId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);

    // 1. Verify non-blocking recovery banner appears
    await page.waitForSelector('[data-testid="project-recovery-banner"]', { timeout: 10000 });
    console.log('  PASS: Contamination warning banner detected corrupted WebOS copy');

    // 2. Open modal & select original WebOS folder
    await page.locator('[data-testid="project-recovery-banner-review-btn"]').click();
    await page.waitForSelector('[data-testid="project-recovery-modal"]', { timeout: 10000 });
    await page.locator('[data-testid="recovery-folder-input"]').setInputFiles(WEBOS_REF_DIR);

    // 3. Verify selective diff & separate suspected injected starter section
    await page.waitForSelector('[data-testid="recovery-file-list"]', { timeout: 25000 });
    const indexChecked = await page.locator('[data-testid="recovery-checkbox-index.html"]').isChecked();
    const readmeChecked = await page.locator('[data-testid="recovery-checkbox-README.md"]').isChecked();
    const injectedSectionVisible = await page.locator('[data-testid="recovery-suspected-injected"]').isVisible();
    const styleRemoveChecked = await page.locator('[data-testid="recovery-remove-style.css"]').isChecked();
    const scriptRemoveChecked = await page.locator('[data-testid="recovery-remove-script.js"]').isChecked();
    assert.equal(indexChecked, true, 'Damaged index.html must be preselected');
    assert.equal(readmeChecked, false, 'Modified README.md must NOT be preselected');
    assert.equal(injectedSectionVisible, true, 'Suspected injected starter files section must appear');
    assert.equal(styleRemoveChecked, false, 'style.css removal must NOT be preselected');
    assert.equal(scriptRemoveChecked, false, 'script.js removal must NOT be preselected');
    console.log('  PASS: Comparison preselected only index.html; kept README.md & injected files unchecked');

    // 4. Cancel leaves everything unchanged
    await page.locator('[data-testid="recovery-cancel-btn"]').click();
    await page.locator('[data-testid="project-recovery-modal"]').waitFor({ state: 'hidden', timeout: 5000 });
    const afterCancel = await readIdbProject(page, corruptId);
    const cancelIndex = afterCancel.files.find((f) => f.path === 'index.html')?.content;
    assert.equal(cancelIndex, DEFAULT_STARTER_HTML, 'Cancel must leave corrupted index.html untouched');
    console.log('  PASS: Cancel left all stored files unchanged');

    // 5. Re-open, select original folder, approve selective recovery
    await page.locator('[data-testid="project-recovery-banner-review-btn"]').click();
    await page.waitForSelector('[data-testid="project-recovery-modal"]', { timeout: 10000 });
    await page.locator('[data-testid="recovery-folder-input"]').setInputFiles(WEBOS_REF_DIR);
    await page.waitForSelector('[data-testid="recovery-file-list"]', { timeout: 25000 });
    await page.locator('[data-testid="recovery-apply-btn"]').click();
    await page.waitForSelector('[data-testid="recovery-status"]', { timeout: 25000 });

    const afterRecovery = await readIdbProject(page, corruptId);
    const recMap = new Map(afterRecovery.files.map((f) => [f.path, f.content]));
    assert.equal(sha256(recMap.get('index.html')), diskHashes['index.html'], 'Recovered index.html must match original hash');
    assert.ok(recMap.get('README.md')?.includes('USER_CUSTOM_EDIT_KEEP_ME'), 'Unrelated user modification must survive recovery');
    assert.equal(recMap.has('style.css'), true, 'style.css must NOT be silently deleted');
    assert.equal(recMap.has('script.js'), true, 'script.js must NOT be silently deleted');
    const cpCount = await countCheckpoints(page, corruptId);
    assert.ok(cpCount >= 1, 'Pre-recovery checkpoint must exist');
    console.log(`  PASS: Selective recovery restored index.html, kept user edit & injected files, checkpoints=${cpCount}`);

    // 6. Test rollback works, then re-apply recovery so final state is repaired
    await page.locator('[data-testid="recovery-rollback-btn"]').click();
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="recovery-status"]')?.textContent || '').includes('Rolled back'),
      { timeout: 15000 },
    );
    const afterRollback = await readIdbProject(page, corruptId);
    assert.equal(
      afterRollback.files.find((f) => f.path === 'index.html')?.content,
      DEFAULT_STARTER_HTML,
      'Rollback must restore pre-recovery state',
    );
    console.log('  PASS: Rollback restored exact pre-recovery state from checkpoint');

    // Re-apply recovery
    await page.locator('[data-testid="recovery-cancel-btn"]').click();
    await page.waitForSelector('[data-testid="project-recovery-banner"]', { timeout: 10000 });
    await page.locator('[data-testid="project-recovery-banner-review-btn"]').click();
    await page.waitForSelector('[data-testid="project-recovery-modal"]', { timeout: 10000 });
    await page.locator('[data-testid="recovery-folder-input"]').setInputFiles(WEBOS_REF_DIR);
    await page.waitForSelector('[data-testid="recovery-file-list"]', { timeout: 25000 });
    await page.locator('[data-testid="recovery-apply-btn"]').click();
    await page.waitForSelector('[data-testid="recovery-status"]', { timeout: 25000 });
    await page.locator('[data-testid="recovery-cancel-btn"]').click();

    // 7. Reload and reopen retain repaired index.html
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissToasts(page);
    const afterReload = await readIdbProject(page, corruptId);
    assert.equal(
      sha256(afterReload.files.find((f) => f.path === 'index.html')?.content),
      diskHashes['index.html'],
      'Repaired index.html must survive reload',
    );
    const bannerAfterRepair = await page
      .locator('[data-testid="project-recovery-banner"]')
      .isVisible()
      .catch(() => false);
    assert.equal(bannerAfterRepair, false, 'Recovery banner must stay gone after repair');
    console.log('  PASS: Repaired WebOS survived reload with zero contamination banner');

    // Optional live preview check on repaired copy if WebOS runtime succeeded earlier
    if (webosRuntimeOutcome.startsWith('PASS')) {
      await waitForWebContainerAndPreview(page, 'SCENARIO-B-REPAIRED');
      const iframeEl = await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 15000 });
      const repFrame = await iframeEl.contentFrame();
      await repFrame.waitForSelector('button[title="Spotlight Search (Cmd+Space)"]', { timeout: 25000 });
      const hasStarter = await repFrame.evaluate(() =>
        (document.body.innerText || '').includes('Welcome to GB Coder'),
      );
      assert.equal(hasStarter, false, 'Repaired copy preview must NOT show Welcome to GB Coder');
      console.log('  PASS: Real WebOS rendered after recovery');
    }

    // =========================================================================
    // SCENARIO C: WRITE ISOLATION + STATIC STARTER FALSE-POSITIVE CHECK
    // =========================================================================
    console.log('\n=== SCENARIO C: STATIC STARTER & A -> B -> A SWITCH ISOLATION ===');
    const staticId = `static-starter-${Date.now().toString(36)}`;
    await seedStaticStarterProject(page, staticId, {
      starterHtml: DEFAULT_STARTER_HTML,
      starterCss: DEFAULT_STARTER_CSS,
      starterJs: DEFAULT_STARTER_JS,
    });
    await page.goto(`${BASE_URL}/app/projects/${staticId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await page.waitForTimeout(800);
    const staticBanner = await page
      .locator('[data-testid="project-recovery-banner"]')
      .isVisible()
      .catch(() => false);
    assert.equal(staticBanner, false, 'Legitimate static starter project must NOT trigger recovery banner');
    console.log('  PASS: Legitimate static starter project showed no false-positive recovery banner');

    // A -> B -> A switch check preserving distinct index.html and nested files
    await page.goto(`${BASE_URL}/app/projects/${importedProjectId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    const finalA = await readIdbProject(page, importedProjectId);
    const finalStatic = await readIdbProject(page, staticId);
    assert.equal(sha256(finalA.files.find((f) => f.path === 'index.html')?.content), diskHashes['index.html']);
    assert.equal(finalStatic.files.find((f) => f.path === 'index.html')?.content, DEFAULT_STARTER_HTML);
    console.log('  PASS: A -> B -> A navigation retained distinct index.html hashes with zero cross-contamination');

    console.log(`\nSUMMARY_RUNTIME=${webosRuntimeOutcome}`);
    if (!webosRuntimeOutcome.startsWith('PASS')) {
      process.exitCode = 2;
    }
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nBUG-005 WEBOS ACCEPTANCE FAILED:', err);
  process.exit(1);
});

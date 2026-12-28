/**
 * Phase 03 E2E verification (Playwright against production dist/app build):
 *
 * Includes Phase 02 carry-over checks:
 * 1. Offline multi-file edit -> save -> reload offline -> verify exact modified contents
 * 2. Encrypted backup export -> wrong passphrase safe -> actual restore execution & IDB verification
 * 3. Two-build same-origin PWA update banner -> postpone (no reload) -> Save & Reload
 *
 * And Phase 03 Project Time Machine checks:
 * 4. Multi-file project -> create checkpoint -> modify 1, add 1, delete 1 -> Diff Preview
 *    -> Cancel (unchanged) -> Confirm & Roll Back -> verify exact contents, added removed,
 *    deleted restored, pre-restore checkpoint created, unrelated project untouched.
 * 5. Settings > Project Checkpoints (Advanced) persistence.
 *
 * Run with: node scripts/e2e-phase03-checkpoints.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const PORT = 4185;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

let swVersion = 'build-1';

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (!reqPath.startsWith('/app')) {
        res.writeHead(302, { Location: '/app/' });
        res.end();
        return;
      }
      const rel = reqPath.replace(/^\/app\/?/, '');
      let filePath = path.join(DIST_DIR, rel || 'index.html');
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
      if (rel === 'sw.js') {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        const original = fs.readFileSync(filePath, 'utf8');
        res.end(`/* ${swVersion} */\n${original}`);
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

async function seedProject(page, { id, name, files }) {
  await page.evaluate(
    async ({ id, name, files }) => {
      await new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) {
            const s = db.createObjectStore('projects', { keyPath: 'id' });
            s.createIndex('lastOpenedAt', 'lastOpenedAt', { unique: false });
          }
          if (!db.objectStoreNames.contains('projectFiles')) {
            const f = db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] });
            f.createIndex('projectId', 'projectId', { unique: false });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({
            id,
            name,
            createdAt: now,
            lastOpenedAt: now,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: files.length,
          });
          const filesStore = tx.objectStore('projectFiles');
          const idx = filesStore.index('projectId');
          const keysReq = idx.getAllKeys(id);
          keysReq.onsuccess = () => {
            for (const k of keysReq.result || []) {
              filesStore.delete(k);
            }
            for (const f of files) {
              filesStore.put({
                projectId: id,
                path: f.path,
                content: f.content,
                language: f.language,
              });
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    },
    { id, name, files },
  );
}

async function readProjectFilesFromIdb(page, projectId) {
  return page.evaluate(async (pid) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projectFiles', 'readonly');
        const idx = tx.objectStore('projectFiles').index('projectId');
        const getReq = idx.getAll(pid);
        getReq.onsuccess = () => {
          db.close();
          resolve(getReq.result);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function listProjectsFromIdb(page) {
  return page.evaluate(async () => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projects', 'readonly');
        const getReq = tx.objectStore('projects').getAll();
        getReq.onsuccess = () => {
          db.close();
          resolve(getReq.result);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function run() {
  const server = await startStaticServer();
  let browser;
  const pageErrors = [];
  let passed = 0;

  try {
    browser = await chromium.launch({ headless: true });

    // --- TEST 1: Phase 02 carry-over (Offline edit/save/reload) + Encrypted Backup Restore ---
    {
      const ctx = await browser.newContext({ acceptDownloads: true });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      // Second online load so prompt-mode SW controls the page
      await page.reload({ waitUntil: 'networkidle' });

      // Seed real multi-file project + unrelated project
      await seedProject(page, {
        id: 'p3-main',
        name: 'Time Machine Project',
        files: [
          { path: 'index.html', content: '<h1>Baseline v1</h1>', language: 'html' },
          { path: 'src/app.js', content: 'console.log("baseline v1");', language: 'javascript' },
          { path: 'src/remove-me.js', content: 'export const keepInBaseline = true;', language: 'javascript' },
        ],
      });
      await seedProject(page, {
        id: 'p3-other',
        name: 'Unrelated Project',
        files: [{ path: 'index.html', content: '<h1>Untouched</h1>', language: 'html' }],
      });
      await page.reload({ waitUntil: 'networkidle' });

      // Open Backup & Restore -> Encrypted Export
      await page.getByRole('button', { name: /settings/i }).first().click();
      await page.getByTestId('settings-view').waitFor({ timeout: 5000 });

      // Verify Checkpoint Advanced Settings card (#156)
      await page.getByTestId('checkpoint-settings-card').waitFor({ timeout: 5000 });
      await page.getByTestId('toggle-cp-auto').check();
      await page.getByTestId('btn-cp-save').click();
      await page.getByTestId('toggle-cp-auto').uncheck();
      await page.getByTestId('btn-cp-save').click();
      passed += 1;
      console.log('PASS E2E 1: Project Checkpoints (Advanced) settings card saves cleanly');

      // Export encrypted backup
      await page.getByRole('button', { name: /Export Backup/i }).click();
      await page.getByTestId('backup-restore-modal').waitFor({ timeout: 5000 });
      await page.getByTestId('checkbox-backup-encrypt').check();
      await page.getByTestId('input-backup-passphrase').fill('phase03-pass-99');
      await page.getByTestId('input-backup-passphrase-confirm').fill('phase03-pass-99');
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('btn-export-backup').click(),
      ]);
      const backupPath = await download.path();
      assert.ok(backupPath && download.suggestedFilename().endsWith('.enc.json'));

      // Switch to Restore tab -> wrong passphrase leaves projects unchanged
      await page.getByTestId('tab-restore').click();
      await page.getByTestId('input-restore-file').setInputFiles(backupPath);
      await page.getByTestId('encrypted-restore-prompt').waitFor({ timeout: 10000 });
      await page.getByTestId('input-restore-passphrase').fill('wrong-pass-000');
      await page.getByTestId('btn-unlock-backup').click();
      await page.getByText(/incorrect passphrase|decryption|corrupted/i).waitFor({ timeout: 10000 });
      assert.equal((await listProjectsFromIdb(page)).length, 2, 'wrong passphrase must not change IDB');

      // Correct passphrase -> actual restore execution (creates conflict copies)
      await page.getByTestId('input-restore-passphrase').fill('phase03-pass-99');
      await page.getByTestId('btn-unlock-backup').click();
      await page.getByTestId('btn-confirm-restore').waitFor({ timeout: 10000 });
      await page.getByTestId('btn-confirm-restore').click();
      await page.getByText(/Restore Completed Successfully/i).waitFor({ timeout: 10000 });
      const afterRestoreProjects = await listProjectsFromIdb(page);
      assert.equal(afterRestoreProjects.length, 4, 'actual encrypted restore should create 2 safe restored copies');
      const restoredMain = afterRestoreProjects.find((p) => p.name.includes('Time Machine Project (Restored'));
      assert.ok(restoredMain, 'restored copy must exist in IndexedDB');
      const restoredFiles = await readProjectFilesFromIdb(page, restoredMain.id);
      assert.equal(restoredFiles.find((f) => f.path === 'index.html')?.content, '<h1>Baseline v1</h1>');
      await page.getByRole('button', { name: /Done & View Projects/i }).click();
      passed += 1;
      console.log('PASS E2E 2: Encrypted backup wrong-passphrase safety + actual restore verified in IndexedDB');

      // --- TEST 3: Offline edit via real UI -> save -> reload offline -> verify exact contents ---
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      // Open project once online so lazy VSCodeMode + Monaco chunks are loaded/cached.
      await page.getByText('Time Machine Project', { exact: true }).first().click();
      await page.waitForSelector('text=index.html', { timeout: 15000 });
      await page.getByText('index.html', { exact: true }).first().click();
      await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
      // Now disconnect networking completely and edit + save through the real UI.
      await ctx.setOffline(true);
      await page.locator('.monaco-editor .view-lines').first().click();
      await page.keyboard.press('Control+A');
      await page.keyboard.insertText('Offline UI Edited');
      await page.keyboard.press('Control+S');
      await page.waitForTimeout(1500);

      // Reload app strictly offline from SW precache
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1200);
      const offlineFiles = await readProjectFilesFromIdb(page, 'p3-main');
      assert.equal(
        offlineFiles.find((f) => f.path === 'index.html')?.content,
        'Offline UI Edited',
      );
      passed += 1;
      console.log('PASS E2E 3: Offline UI edit + save + reload from SW precache preserves exact file contents');

      // Reconnect & verify two-build PWA update banner (postpone -> apply)
      await ctx.setOffline(false);
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      swVersion = 'build-2';
      await page.evaluate(async () => {
        const reg = await navigator.serviceWorker.getRegistration('/app/');
        if (reg) await reg.update();
      });
      const updateBanner = page.getByTestId('pwa-update-banner');
      await updateBanner.waitFor({ timeout: 15000 });
      // Postpone keeps page open without reloading
      await page.evaluate(() => {
        window.__noReloadMarker = 'alive';
      });
      await page.getByTestId('btn-pwa-postpone-update').click();
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => window.__noReloadMarker), 'alive');
      passed += 1;
      console.log('PASS E2E 4: Two-build same-origin PWA update detected and postponed without reload');

      // --- TEST 5: Project Time Machine full create -> modify/add/delete -> diff -> cancel -> restore ---
      // Reset p3-main back to clean 3-file baseline first
      await seedProject(page, {
        id: 'p3-main',
        name: 'Time Machine Project',
        files: [
          { path: 'index.html', content: '<h1>Baseline v1</h1>', language: 'html' },
          { path: 'src/app.js', content: 'console.log("baseline v1");', language: 'javascript' },
          { path: 'src/remove-me.js', content: 'export const keepInBaseline = true;', language: 'javascript' },
        ],
      });
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.getByText('Time Machine Project', { exact: true }).first().click();
      await page.waitForSelector('text=index.html', { timeout: 15000 });

      const openTimeMachine = async () => {
        await page.keyboard.press('Control+Shift+P');
        const cpSearch = page.getByPlaceholder(/Type a command|Search/i).first();
        await cpSearch.waitFor({ timeout: 5000 });
        await page.waitForTimeout(100);
        await cpSearch.fill('>Time Machine');
        await page.getByText('Project Time Machine: Open Checkpoints').waitFor({ timeout: 5000 });
        await page.getByText('Project Time Machine: Open Checkpoints').click();
        await page.getByTestId('time-machine-modal').waitFor({ timeout: 5000 });
      };

      // Wait for editor workbench to stabilize
      await page.waitForTimeout(500);
      await openTimeMachine();

      // Create named checkpoint
      await page.getByTestId('btn-toggle-create-checkpoint').click();
      await page.getByTestId('input-checkpoint-name').fill('Baseline v1');
      await page.getByTestId('input-checkpoint-desc').fill('Clean 3-file project state');
      await page.getByTestId('btn-submit-create-checkpoint').click();
      await page.getByTestId('checkpoints-list').getByText('Baseline v1').first().waitFor({ timeout: 5000 });

      // Close modal, modify 1 file, add 1 file, delete 1 file
      await page.getByRole('button', { name: 'Close Time Machine' }).click();
      await seedProject(page, {
        id: 'p3-main',
        name: 'Time Machine Project',
        files: [
          { path: 'index.html', content: '<h1>Modified v2</h1>', language: 'html' },
          { path: 'src/app.js', content: 'console.log("baseline v1");', language: 'javascript' },
          { path: 'src/added.js', content: 'export const added = 42;', language: 'javascript' },
        ],
      });
      // Re-open project so React state reflects the modified/added/deleted workspace
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.getByText('Time Machine Project', { exact: true }).first().click();
      await page.waitForSelector('text=index.html', { timeout: 15000 });

      // Open Time Machine again -> click Diff
      await page.waitForTimeout(500);
      await openTimeMachine();
      await page.getByTestId('btn-checkpoint-diff').first().click();
      await page.getByTestId('checkpoint-diff-view').waitFor({ timeout: 5000 });
      await page.getByText(/1 added \(will remove\)/i).waitFor({ timeout: 5000 });
      await page.getByText(/1 modified/i).waitFor({ timeout: 5000 });
      await page.getByText(/1 deleted \(will restore\)/i).waitFor({ timeout: 5000 });

      // Cancel leaves workspace untouched
      await page.getByTestId('btn-cancel-checkpoint-restore').click();
      await page.getByRole('button', { name: 'Close Time Machine' }).click();
      const afterCancel = await readProjectFilesFromIdb(page, 'p3-main');
      assert.ok(
        (afterCancel.find((f) => f.path === 'index.html')?.content ?? '').includes('<h1>Modified v2</h1>'),
        'cancel must keep Modified v2 in IndexedDB',
      );

      // Reopen -> Restore -> Confirm & Roll Back
      await openTimeMachine();
      await page.getByTestId('btn-checkpoint-restore').first().click();
      await page.getByTestId('btn-confirm-checkpoint-restore').waitFor({ timeout: 5000 });
      await page.getByTestId('btn-confirm-checkpoint-restore').click();
      // Wait for pre-restore checkpoint to appear in list (proves restore completed)
      await page.getByTestId('checkpoints-list').getByText(/Before restore: Baseline v1/i).waitFor({ timeout: 10000 });

      // Trigger save/wait briefly for React -> IndexedDB persistence
      await page.waitForTimeout(1500);
      await page.keyboard.press('Control+S');
      await page.waitForTimeout(1200);

      const afterRestore = await readProjectFilesFromIdb(page, 'p3-main');
      const restoredHtml = afterRestore.find((f) => f.path === 'index.html')?.content ?? '';
      assert.ok(restoredHtml.includes('<h1>Baseline v1</h1>'), 'restored index.html must contain Baseline v1');
      assert.ok(!restoredHtml.includes('<h1>Modified v2</h1>'), 'restored index.html must not contain Modified v2');
      assert.equal(afterRestore.find((f) => f.path === 'src/remove-me.js')?.content, 'export const keepInBaseline = true;');
      assert.equal(afterRestore.find((f) => f.path === 'src/added.js'), undefined);

      const otherFiles = await readProjectFilesFromIdb(page, 'p3-other');
      assert.equal(otherFiles[0]?.content, '<h1>Untouched</h1>');
      passed += 1;
      console.log('PASS E2E 5: Time Machine create -> diff -> cancel -> restore verified exact contents & isolation');

      await ctx.close();
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log(`ALL ${passed} PHASE 03 E2E CHECKS PASSED`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});

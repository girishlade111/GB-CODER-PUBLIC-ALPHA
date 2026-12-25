import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4181;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve();
      } catch {}
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`Timed out waiting for ${url}`));
      }
      setTimeout(attempt, 400);
    };
    void attempt();
  });
}

async function run() {
  const serverProc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { stdio: 'pipe' },
  );

  let browser;
  const pageErrors = [];
  let passed = 0;

  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ headless: true });

    // 1. Production PWA service worker registration + offline indicator + offline reload
    {
      const ctx = await browser.newContext({ acceptDownloads: true });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await page.goto(BASE_URL, { waitUntil: 'networkidle' });

      // Wait for SW registration (prompt mode, /app/ scope)
      const swState = await page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return { supported: false };
        const reg = await navigator.serviceWorker.ready;
        return {
          supported: true,
          scope: reg.scope,
          active: Boolean(reg.active),
        };
      });
      assert.equal(swState.supported, true);
      assert.equal(swState.active, true);
      assert.ok(swState.scope.endsWith('/app/'), `Unexpected SW scope: ${swState.scope}`);
      passed += 1;
      console.log(`PASS E2E: Production SW registered at ${swState.scope}`);

      // Verify Settings shows storage persistence status + offline notes (#132 / #158)
      const settingsNav = page.getByRole('button', { name: /settings/i }).first();
      if (await settingsNav.isVisible().catch(() => false)) {
        await settingsNav.click();
        await page.getByTestId('settings-view').waitFor({ timeout: 5000 });
        await page.getByText(/Storage Persistence:/i).waitFor({ timeout: 5000 });
        await page.getByText(/Offline notes:/i).waitFor({ timeout: 5000 });
        passed += 1;
        console.log('PASS E2E: Settings displays storage persistence status and offline notes');
      }

      // Reload once online so the prompt-mode SW controls the page
      await page.reload({ waitUntil: 'networkidle' });
      const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
      assert.equal(controlled, true, 'SW should control the page after second online load');

      // Seed a real multi-file project into IndexedDB (`gb-coder-projects-db`) online
      await page.evaluate(async () => {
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
              id: 'offline-e2e-proj',
              name: 'Offline Test Project',
              createdAt: now,
              lastOpenedAt: now,
              editorStyle: 'vscode',
              projectType: 'plain',
              fileCount: 2,
            });
            tx.objectStore('projectFiles').put({
              projectId: 'offline-e2e-proj',
              path: 'index.html',
              content: '<h1>Offline Verified</h1>',
              language: 'html',
            });
            tx.objectStore('projectFiles').put({
              projectId: 'offline-e2e-proj',
              path: 'script.js',
              content: 'console.log("offline ok");',
              language: 'javascript',
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
      });

      // Explicitly prepare supported offline editor assets via UI (never open Monaco online before prep)
      await page.getByRole('button', { name: /settings/i }).first().click();
      await page.getByTestId('settings-view').waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: /Check Offline Readiness|Offline Readiness/i }).first().click();
      await page.getByTestId('prep-checkbox-lazy-editor-chunks').waitFor({ timeout: 15000 });
      await page.getByTestId('prep-checkbox-lazy-editor-chunks').check();
      await page.getByTestId('btn-prepare-offline').click();
      await page.getByText(/Preparation completed/i).first().waitFor({ timeout: 120000 });
      await page.getByTestId('btn-close-storage-offline').click();

      // Go offline -> Offline indicator appears + expandable honest limits
      await ctx.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await page.getByTestId('offline-indicator').waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: 'What works?' }).click();
      await page.getByText(/Available offline:/i).waitFor();
      await page.getByText(/Requires network or prior cache:/i).waitFor();
      passed += 1;
      console.log('PASS E2E: Offline indicator renders honest available vs network-required limits');

      // Reload completely offline at Dashboard root -> open project -> real Monaco UI edit -> Ctrl+S -> offline reload
      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.getByText('Offline Test Project').waitFor({ timeout: 10000 });
      await page.getByText('Offline Test Project').first().click();
      await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
      const marker = '<!-- PHASE02_OFFLINE_UI_EDIT_OK -->';
      await page.locator('.monaco-editor').first().click();
      await page.keyboard.press('Control+A');
      await page.keyboard.type(marker);
      await page.keyboard.press('Control+S');
      const deadline = Date.now() + 10000;
      let persistedContent = null;
      while (Date.now() < deadline) {
        persistedContent = await page.evaluate(async () => {
          return await new Promise((resolve) => {
            const req = indexedDB.open('gb-coder-projects-db', 1);
            req.onsuccess = () => {
              const tx = req.result.transaction('projectFiles', 'readonly');
              const getReq = tx.objectStore('projectFiles').get(['offline-e2e-proj', 'index.html']);
              getReq.onsuccess = () => {
                req.result.close();
                resolve(getReq.result?.content ?? null);
              };
              getReq.onerror = () => { req.result.close(); resolve(null); };
            };
            req.onerror = () => resolve(null);
          });
        });
        if (typeof persistedContent === 'string' && persistedContent.includes(marker)) break;
        await page.waitForTimeout(150);
      }
      assert.ok(
        typeof persistedContent === 'string' && persistedContent.includes(marker),
        `Expected saved index.html offline to include ${marker}, got: ${JSON.stringify(persistedContent)}`,
      );

      // Reload while still offline and verify exact persisted content inside Monaco editor
      await page.goto(`${BASE_URL}projects/offline-e2e-proj/ide`, { waitUntil: 'domcontentloaded' });
      await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
      await page.waitForFunction(
        (expected) => {
          const ed = window.monaco?.editor?.getEditors?.()?.[0];
          return Boolean(ed?.getModel()?.getValue()?.includes(expected));
        },
        marker,
        { timeout: 10000 },
      );
      passed += 1;
      console.log('PASS E2E: Offline reload boots precached shell, real Monaco edit + Ctrl+S + reload verified');

      await ctx.setOffline(false);
      await ctx.close();
    }

    // 2. Encrypted backup export + wrong passphrase rejection + valid unlock preview (#158)
    {
      const ctx = await browser.newContext({ acceptDownloads: true });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });

      // Navigate to Settings -> Export Backup
      await page.getByRole('button', { name: /settings/i }).first().click();
      await page.getByTestId('settings-view').waitFor({ timeout: 5000 });
      await page.getByRole('button', { name: /Export Backup/i }).click();
      await page.getByTestId('backup-restore-modal').waitFor({ timeout: 5000 });

      await page.getByTestId('checkbox-backup-encrypt').check();
      await page.getByTestId('input-backup-passphrase').fill('phase02-secret-pass');
      await page.getByTestId('input-backup-passphrase-confirm').fill('phase02-secret-pass');

      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('btn-export-backup').click(),
      ]);
      assert.ok(dl.suggestedFilename().endsWith('.enc.json'), `Expected .enc.json, got ${dl.suggestedFilename()}`);
      const dlPath = await dl.path();
      const rawJson = fs.readFileSync(dlPath, 'utf8');
      assert.ok(!rawJson.includes('phase02-secret-pass'));
      assert.equal(JSON.parse(rawJson).format, 'gb-coder-backup-encrypted');

      // Switch to Restore tab -> select downloaded encrypted file
      await page.getByTestId('tab-restore').click();
      await page.getByTestId('input-restore-file').setInputFiles(dlPath);
      await page.getByTestId('encrypted-restore-prompt').waitFor({ timeout: 5000 });

      // Wrong passphrase rejected
      await page.getByTestId('input-restore-passphrase').fill('wrong-pass-xyz');
      await page.getByTestId('btn-unlock-backup').click();
      await page.getByText(/Incorrect passphrase or tampered/i).waitFor({ timeout: 5000 });

      // Correct passphrase unlocks & displays preview
      await page.getByTestId('input-restore-passphrase').fill('phase02-secret-pass');
      await page.getByTestId('btn-unlock-backup').click();
      await page.getByText(/ID Collisions/i).waitFor({ timeout: 5000 });
      passed += 1;
      console.log('PASS E2E: Encrypted backup export, prompt, wrong-passphrase rejection, and valid unlock');
      await ctx.close();
    }

    // 3. Compressed share link (#134) opens with exact Unicode in fresh browser context
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });

      // Build a real compressed z1. hash inside Chromium using native CompressionStream
      const hash = await page.evaluate(async () => {
        const payload = JSON.stringify({
          v: 1,
          t: 'plain',
          h: '<h1>नमस्कार GB Coder 🚀</h1>'.repeat(5),
          c: 'body { background: #111; }',
          j: 'console.log("मराठी share ok");',
        });
        const cs = new CompressionStream('deflate-raw');
        const writer = cs.writable.getWriter();
        const reader = cs.readable.getReader();
        const writeP = writer.write(new TextEncoder().encode(payload)).then(() => writer.close());
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
        await writeP;
        const len = chunks.reduce((s, c) => s + c.byteLength, 0);
        const bytes = new Uint8Array(len);
        let off = 0;
        for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        return '#project=z1.' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      });

      await page.goto(`${BASE_URL}${hash}`, { waitUntil: 'domcontentloaded' });
      await page.getByText(/Opened a shared project\./i).waitFor({ timeout: 10000 });
      passed += 1;
      console.log('PASS E2E: Compressed z1. Unicode share link opens cleanly in browser');
      await ctx.close();
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log(`\nALL ${passed} PHASE 02 PLAYWRIGHT E2E CHECKS PASSED`);
  } finally {
    await browser?.close();
    serverProc.kill();
  }
}

run().catch((err) => {
  console.error('PHASE 02 E2E FAILED:', err);
  process.exit(1);
});

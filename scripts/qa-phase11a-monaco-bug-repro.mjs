/**
 * Focused reproduction of:
 * 1. Phase 11A Prepare for Offline false-positive ("Edit: READY" while editor.main & monaco-react are missing offline).
 * 2. CodeHistoryPage AI Operations tab always empty (selectionHistory={[]}).
 * 3. Live COEP/COOP resource header test verification on port 4175.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4285;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = `${BASE}/app/`;
const EVIDENCE_DIR = path.resolve(process.cwd(), 'docs/qa/evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(url);
        if (r.ok) return resolve();
      } catch {}
      if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for ${url}`));
      setTimeout(tick, 300);
    };
    void tick();
  });
}

async function run() {
  const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'pipe',
  });

  let browser;
  const result = {};
  try {
    await waitForServer(APP_URL);
    browser = await chromium.launch({ headless: true });

    // --- TEST 1: Phase 11A Prepare for Offline Monaco false-positive ---
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      const failed = [];
      page.on('requestfailed', (req) => failed.push({ url: req.url(), reason: req.failure()?.errorText || 'failed' }));

      await page.goto(APP_URL, { waitUntil: 'networkidle' });
      await page.evaluate(async () => {
        if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
      });
      // Second load so SW controls page
      await page.reload({ waitUntil: 'networkidle' });
      const swControlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));

      // Open Settings -> Offline Readiness
      await page.getByRole('button', { name: /Settings/i }).first().click();
      await page.getByTestId('settings-view').waitFor({ timeout: 10000 });
      await page.getByRole('button', { name: /Check Offline Readiness|Offline Readiness/i }).first().click();
      await page.getByTestId('storage-offline-modal').waitFor({ timeout: 10000 });
      await page.getByTestId('tab-offline-readiness').click();
      await page.getByTestId('offline-category-edit').waitFor({ timeout: 10000 });

      const editBefore = (await page.getByTestId('offline-category-edit').innerText()).replace(/\s+/g, ' ').trim();

      // Prepare ONLY lazy-editor-chunks
      await page.getByTestId('prep-checkbox-lazy-editor-chunks').check();
      await page.getByTestId('btn-prepare-offline').click();

      // Wait for preparation to complete and recheck
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-testid="btn-prepare-offline"]');
          return btn && !btn.disabled;
        },
        { timeout: 30000 },
      ).catch(() => {});
      await page.waitForTimeout(2500);

      const editAfter = (await page.getByTestId('offline-category-edit').innerText()).replace(/\s+/g, ' ').trim();
      const prepPanelText = (await page.getByTestId('offline-prep-panel').innerText()).replace(/\s+/g, ' ').trim();

      const cacheEntriesAfter = await page.evaluate(async () => {
        const out = {};
        for (const name of await caches.keys()) {
          const c = await caches.open(name);
          const keys = await c.keys();
          out[name] = keys
            .map((k) => new URL(k.url).pathname)
            .filter((p) => /editor|monaco|worker|jszip|fullstack/i.test(p));
        }
        return out;
      });

      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-p11a-false-ready-edit.png'), fullPage: false });

      // Seed minimal project in IDB so we can navigate to /ide offline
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
              id: 'p11a-repro',
              name: 'P11A Repro',
              createdAt: now,
              lastOpenedAt: now,
              editorStyle: 'vscode',
              projectType: 'plain',
              fileCount: 1,
            });
            tx.objectStore('projectFiles').put({
              projectId: 'p11a-repro',
              path: 'index.html',
              content: '<h1>Repro</h1>',
              language: 'html',
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        });
      });

      // Disconnect network and try to open IDE!
      await ctx.setOffline(true);
      await page.goto(`${BASE}/app/projects/p11a-repro/ide`, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(4000);
      const monacoVisible = await page.locator('.monaco-editor').first().isVisible().catch(() => false);
      const pageHeading = await page.locator('h1, h2').first().innerText().catch(() => '');

      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-p11a-offline-ide-broken.png'), fullPage: false });

      result.phase11aFalsePositive = {
        swControlled,
        editBefore: editBefore.slice(0, 180),
        editAfter: editAfter.slice(0, 220),
        prepNote: prepPanelText.slice(0, 320),
        cacheEntriesAfter,
        monacoVisibleOffline: monacoVisible,
        offlinePageHeading: pageHeading,
        offlineFailedAssets: failed.filter((f) => /editor|monaco|worker|fullstack/i.test(f.url)),
      };
      await ctx.close();
    }

    // --- TEST 2: CodeHistoryPage AI Operations tab check ---
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await ctx.newPage();
      await page.goto(APP_URL, { waitUntil: 'networkidle' });
      // Create a plain project via New Project UI (static editor)
      await page.getByRole('button', { name: /\+?\s*New Project/i }).first().click();
      await page.waitForTimeout(400);
      const nameInput = page.locator('input[type="text"]').first();
      if (await nameInput.isVisible().catch(() => false)) {
        await nameInput.fill('QA Plain History Check');
      }
      const htmlBtn = page.getByRole('button', { name: /HTML \/ CSS \/ JS|Plain/i }).first();
      if (await htmlBtn.isVisible().catch(() => false)) await htmlBtn.click();
      const createBtn = page.getByRole('button', { name: /Create Project/i }).first();
      if (await createBtn.isVisible().catch(() => false)) await createBtn.click();
      await page.waitForTimeout(1500);
      const histBtn = page.getByRole('button', { name: /History/i }).first();
      if (await histBtn.isVisible().catch(() => false)) {
        await histBtn.click();
        await page.waitForTimeout(400);
        await page.getByRole('button', { name: /AI Operations/i }).click();
        await page.waitForTimeout(300);
        const body = await page.locator('body').innerText();
        result.codeHistoryAiTab = {
          reachable: true,
          showsEmptyState: /No AI operations found/i.test(body),
          url: page.url(),
        };
        await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-code-history-ai-empty.png'), fullPage: false });
      } else {
        result.codeHistoryAiTab = { reachable: false, url: page.url() };
      }
      await ctx.close();
    }

    fs.writeFileSync(path.join(EVIDENCE_DIR, 'qa-phase11a-repro.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await browser?.close();
    server.kill();
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * Interactive Manual Acceptance Harness: Phase 12-FOLLOWUP Live Preview Capture
 * (VR-03 & VR-18).
 *
 * Launches a dedicated local preview server (`scripts/preview-combined.mjs`),
 * opens a headed Google Chrome / Chromium window seeded ONLY with the harmless
 * isolated `VISUAL-LIVE-QA` HTML/CSS fixture project (no user projects, no
 * credentials, no private tabs), and prints the exact owner steps for manual
 * OS/browser `getDisplayMedia` permission approval.
 *
 * This script NEVER automates, suppresses, or simulates browser capture
 * permissions. All approvals require explicit owner interaction.
 *
 * Usage: node scripts/manual-live-capture-qa.mjs
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4395;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
const EVID_DIR = path.resolve('docs/qa/evidence/phase12-followup');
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

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
  stdio: 'pipe',
});

const deadline = Date.now() + 20000;
let healthy = false;
while (Date.now() < deadline) {
  if (await waitHealth()) {
    healthy = true;
    break;
  }
  await new Promise((r) => setTimeout(r, 250));
}

if (!healthy) {
  server.kill('SIGTERM');
  console.error('ERROR: Preview server failed to respond on /api/health. Run `npm run build` first.');
  process.exit(1);
}

console.log('\n=== GB Coder Phase 12-FOLLOWUP Manual Live Capture Harness ===');
console.log(`Server URL: ${BASE_URL}`);
console.log(`Evidence output dir: ${EVID_DIR}`);
console.log('\nOpening dedicated headed browser context with isolated project VISUAL-LIVE-QA...');

const browser = await chromium.launch({
  headless: false,
  channel: fs.existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
    ? 'chrome'
    : undefined,
});

try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 } });
  const page = await ctx.newPage();

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    const now = Date.now();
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
          id: 'visual-live-qa',
          name: 'VISUAL-LIVE-QA',
          createdAt: now,
          lastOpenedAt: now,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 2,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'visual-live-qa',
          path: 'index.html',
          content: [
            '<!DOCTYPE html>',
            '<html lang="en">',
            '<head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head>',
            '<body>',
            '  <main class="card">',
            '    <h1>VISUAL-LIVE-QA</h1>',
            '    <p class="label">Deterministic Fixture v1</p>',
            '    <div class="swatch" aria-label="Color swatch"></div>',
            '  </main>',
            '</body>',
            '</html>',
          ].join('\n'),
          language: 'html',
          updatedAt: now,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'visual-live-qa',
          path: 'style.css',
          content: [
            'body { margin: 0; padding: 24px; font-family: system-ui, sans-serif; background: #f8fafc; color: #0f172a; }',
            '.card { max-width: 360px; border: 2px solid #cbd5e1; border-radius: 12px; padding: 20px; background: #ffffff; }',
            'h1 { margin: 0 0 8px; font-size: 20px; }',
            '.label { margin: 0 0 16px; font-size: 14px; color: #475569; }',
            '.swatch { width: 160px; height: 72px; border-radius: 8px; background: #2563eb; }',
          ].join('\n'),
          language: 'css',
          updatedAt: now,
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });

  await page.goto(`${BASE_URL}projects/visual-live-qa/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 30000 });

  console.log('\nReady! Follow these owner steps manually:');
  console.log('1. Click "Visual" in the Live Preview toolbar.');
  console.log('2. Create scenario "Live Swatch Desktop" (Desktop preset).');
  console.log('3. Click "Capture Baseline". In the browser picker, select ONLY this "GB Coder" tab.');
  console.log('4. Confirm the baseline shows ONLY the white card + blue swatch (no IDE chrome).');
  console.log('5. Click "Capture Current" (unchanged) -> Compare -> confirm Match (0 px).');
  console.log('6. Edit style.css: change .swatch background from #2563eb to #ea580c.');
  console.log('7. Reopen Visual Regression Board -> "Capture Current" -> Compare -> confirm diff detected.');
  console.log('8. For VR-18: click "Auto-Compare: OFF" to enable -> select ONLY this tab -> observe "LIVE CAPTURE ACTIVE" badge.');
  console.log('9. Edit style.css again (e.g. #ea580c -> #16a34a) -> wait ~1.5s -> confirm automatic comparison ran.');
  console.log('10. Click "Auto-Compare: ON (Stop)" or browser "Stop sharing" -> confirm capture stopped immediately.');
  console.log('\nPress Ctrl+C when finished to close the browser and stop the preview server.\n');

  await new Promise(() => {});
} finally {
  await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

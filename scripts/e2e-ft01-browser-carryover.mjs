/**
 * FT-01 Real-Browser Carryover Verification
 *
 * 1. Verifies crossTabLock single-writer exclusion on PGlite across two real Chromium tabs.
 * 2. Verifies crossTabLock single-writer exclusion on DuckDB-WASM across two real Chromium tabs.
 * 3. Verifies ExportShareModal actual clipboard rejection triggers manual-copy fallback box.
 *
 * Usage: node scripts/e2e-ft01-browser-carryover.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const VITE_PORT = 4395;
const DIST_PORT = 4396;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-ft01-e2e-'));

function stopProc(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function waitUrl(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const viteProc = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'],
  { cwd: process.cwd(), stdio: 'ignore' },
);
const distProc = spawn(
  process.execPath,
  ['scripts/preview-combined.mjs', `--port=${DIST_PORT}`],
  { cwd: process.cwd(), stdio: 'ignore' },
);

let ctx;
try {
  await Promise.all([
    waitUrl(`http://127.0.0.1:${VITE_PORT}/app/`),
    new Promise((resolve, reject) => {
      const end = Date.now() + 25000;
      const tick = () => {
        const req = http.get(`http://127.0.0.1:${DIST_PORT}/api/health`, (res) => {
          res.resume();
          if (res.statusCode === 200) resolve();
          else if (Date.now() < end) setTimeout(tick, 250);
          else reject(new Error('preview-combined timed out'));
        });
        req.on('error', () => { if (Date.now() < end) setTimeout(tick, 250); else reject(new Error('preview-combined timed out')); });
      };
      tick();
    }),
  ]);

  ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });

  // 1. PGlite & DuckDB crossTabLock across two real Chromium tabs
  const tabA = ctx.pages()[0] || (await ctx.newPage());
  const tabB = await ctx.newPage();
  tabA.setDefaultTimeout(120000);
  tabB.setDefaultTimeout(120000);
  await Promise.all([
    tabA.goto(`http://127.0.0.1:${VITE_PORT}/app/`, { waitUntil: 'domcontentloaded' }),
    tabB.goto(`http://127.0.0.1:${VITE_PORT}/app/`, { waitUntil: 'domcontentloaded' }),
  ]);

  for (const engineId of ['pglite', 'duckdb-wasm']) {
    const projId = `ft01-xtab-${engineId}`;
    const dbId = await tabA.evaluate(async ({ pId, eId }) => {
      const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
      const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
      const mgr = new DatabaseManager(new DatabasePersistenceStore());
      await mgr.attachProject(pId);
      const meta = await mgr.createDatabase({
        projectId: pId, name: `shared_${eId}`, engineId: eId, preferPersistent: true, openAfterCreate: true,
      });
      window.__ft01MgrA = mgr;
      return meta.id;
    }, { pId: projId, eId: engineId });

    const tabBBlocked = await tabB.evaluate(async ({ pId, dId }) => {
      const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
      const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
      const mgr = new DatabaseManager(new DatabasePersistenceStore());
      await mgr.attachProject(pId);
      try {
        await mgr.openDatabase(dId);
        await mgr.closeActive();
        return { opened: true, code: null };
      } catch (err) {
        return { opened: false, code: err?.code ?? null, msg: err instanceof Error ? err.message : String(err) };
      }
    }, { pId: projId, dId: dbId });

    await tabA.evaluate(async () => {
      await window.__ft01MgrA.closeActive();
    });

    const tabBAfter = await tabB.evaluate(async ({ pId, dId }) => {
      const { DatabaseManager } = await import('/app/src/services/database/databaseManager.ts');
      const { DatabasePersistenceStore } = await import('/app/src/services/database/storage.ts');
      const mgr = new DatabaseManager(new DatabasePersistenceStore());
      await mgr.attachProject(pId);
      await mgr.openDatabase(dId);
      await mgr.closeActive();
      return { openedAfterRelease: true };
    }, { pId: projId, dId: dbId });

    assert.equal(tabBBlocked.opened, false, `${engineId}: Tab B must be blocked while Tab A holds lock`);
    assert.equal(tabBBlocked.code, 'DB_POLICY_BLOCKED', `${engineId}: Expected DB_POLICY_BLOCKED`);
    assert.equal(tabBAfter.openedAfterRelease, true, `${engineId}: Tab B must open after Tab A releases lock`);
    console.log(`  PASS  FT01-E2E-XTAB-${engineId}: blocked in Tab B (DB_POLICY_BLOCKED), opened cleanly after release`);
  }

  // 2. ExportShareModal actual clipboard rejection fallback on served dist/
  const sharePage = await ctx.newPage();
  const baseUrl = `http://127.0.0.1:${DIST_PORT}/app/`;
  await sharePage.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: () => Promise.reject(new DOMException('Clipboard write denied by test', 'NotAllowedError')),
      },
      configurable: true,
    });
  });
  await sharePage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await sharePage.evaluate(async () => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    const now = Date.now();
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt');
        if (!db.objectStoreNames.contains('projectFiles')) db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        tx.objectStore('projects').put({ id: 'ft01-share', name: 'FT01 Share', createdAt: now, lastOpenedAt: now, editorStyle: 'plain', projectType: 'plain', fileCount: 1 });
        tx.objectStore('projectFiles').put({ projectId: 'ft01-share', path: 'index.html', content: '<h1>Share Fallback</h1>', language: 'html' });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
  await sharePage.goto(`${baseUrl}projects/ft01-share/ide`, { waitUntil: 'domcontentloaded' });
  const shareBtn = sharePage.getByRole('button', { name: /share/i }).first();
  await shareBtn.waitFor({ timeout: 20000 });
  await shareBtn.click();
  await sharePage.getByTestId('btn-copy-share-link').waitFor({ timeout: 10000 });
  await sharePage.getByTestId('btn-copy-share-link').click();
  await sharePage.getByTestId('share-link-result-box').waitFor({ timeout: 10000 });
  const boxText = await sharePage.getByTestId('share-link-result-box').innerText();
  const linkVal = await sharePage.getByTestId('input-share-link-fallback').inputValue();
  assert.match(boxText, /Clipboard blocked: copy link manually/i);
  assert.match(linkVal, /^https?:\/\//);
  console.log('  PASS  FT01-E2E-CLIPBOARD: clipboard rejection triggered manual-copy fallback with valid URL');
} finally {
  if (ctx) await ctx.close().catch(() => {});
  stopProc(viteProc);
  stopProc(distProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

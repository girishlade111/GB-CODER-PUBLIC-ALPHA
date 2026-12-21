#!/usr/bin/env node
/**
 * Focused real-browser verification for stale-chunk recovery hardening.
 *
 * Drives the real recovery path: the lazily-loaded import engine chunk is made
 * to 404 (simulating a tab left open across a deploy), a file is dropped to
 * request it, and the two outcomes are asserted:
 *
 *   A. Unsaved editor work that cannot be persisted blocks the automatic reload
 *      and surfaces an actionable error. The editor buffer is still there.
 *   B. With nothing unsaved, recovery clears only GB Coder-owned caches and the
 *      /app/ service worker, then reloads onto fresh HTML.
 *
 * Run with: node scripts/e2e-stale-chunk-recovery.mjs
 */

import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

const PORT = 4197;
const BASE = `http://localhost:${PORT}`;
const APP_URL = `${BASE}/app/`;

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => {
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
    await new Promise((r) => setTimeout(r, 400));
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  throw new Error('Preview server failed to start within 25s');
}

/** Injects a vscode-style project straight into IndexedDB. */
async function seedProject(page, id, name, files) {
  await page.evaluate(
    async ({ id, name, files }) => {
      const openDb = () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('projects')) {
              db.createObjectStore('projects', { keyPath: 'id' }).createIndex(
                'lastOpenedAt',
                'lastOpenedAt',
              );
            }
            if (!db.objectStoreNames.contains('projectFiles')) {
              db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex(
                'projectId',
                'projectId',
              );
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });

      const db = await openDb();
      const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
      const pStore = tx.objectStore('projects');
      const fStore = tx.objectStore('projectFiles');
      const now = Date.now();
      pStore.put({
        id,
        name,
        createdAt: now - 50000,
        lastOpenedAt: now - 1000,
        editorStyle: 'vscode',
        projectType: 'plain',
        entry: undefined,
        fileCount: files.length,
      });
      for (const f of files) {
        fStore.put({ projectId: id, path: f.path, content: f.content });
      }
      await new Promise((res) => (tx.oncomplete = res));
    },
    { id, name, files },
  );
}

/** Dispatches a synthetic file drop on window, the app's real import trigger. */
async function dropFile(page, name, content) {
  await page.evaluate(
    ({ name, content }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([content], name, { type: 'text/plain' }));
      const ev = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      window.dispatchEvent(ev);
    },
    { name, content },
  );
}

async function run() {
  let server = null;
  let context = null;
  const userDataDir = mkdtempSync(join(tmpdir(), 'gb-stale-chunk-'));

  try {
    server = await startServer();
    console.log(`[STALE-CHUNK] Preview server active at ${BASE}`);

    context = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });
    const page = context.pages()[0] || (await context.newPage());
    page.on('pageerror', (err) => console.error('[PAGEERROR]', err.message));

    await page.addInitScript(() => {
      window.localStorage.setItem('gbcoder_onboarded', 'true');
    });

    // ── Seed a project and open it in the editor ─────────────────────────────
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await seedProject(page, 'proj-stale-chunk', 'stale-chunk-demo', [
      { path: 'index.html', content: '<h1>stale chunk demo</h1>' },
      { path: 'app.js', content: 'console.log("v1");' },
    ]);
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.locator('text=stale-chunk-demo').first().click();
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    console.log('[STALE-CHUNK] Editor opened for seeded project.');

    // ── Seed one GB Coder cache and one foreign cache on the live origin ─────
    await page.evaluate(async () => {
      const ours = await caches.open('workbox-precache-v2-https://example.test/app/');
      await ours.put('/app/probe', new Response('gb'));
      const foreign = await caches.open('marketing-site-v3');
      await foreign.put('/probe', new Response('other'));
    });

    // ── Make the lazy import-engine chunk 404, as after a deploy ─────────────
    const chunkPattern = /\/app\/assets\/importEngine-[^/]+\.js$/;
    let chunkRequests = 0;
    await context.route(chunkPattern, (route) => {
      chunkRequests += 1;
      return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });
    });

    // ── Scenario A: unsaved work that cannot be persisted blocks the reload ──
    const editor = page.locator('.monaco-editor textarea').first();
    await editor.waitFor({ timeout: 15000 });
    // Monaco's own layer intercepts pointer events on the textarea; focus it
    // directly and type through the keyboard so the buffer becomes dirty.
    await page.evaluate(() => {
      const ta = document.querySelector('.monaco-editor textarea');
      if (ta) ta.focus();
    });
    await page.keyboard.type('Z');
    await page.waitForTimeout(300);

    // Force IndexedDB writes to fail so the guard cannot preserve the buffer.
    await page.evaluate(() => {
      window.__realIdbPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function () {
        throw new Error('simulated quota failure');
      };
    });

    let navigations = 0;
    page.on('framenavigated', () => {
      navigations += 1;
    });

    await dropFile(page, 'dropped.txt', 'hello');

    // Wait for the recovery attempt to run and be refused.
    await page.waitForFunction(
      () => document.body.innerText.includes('unsaved work is not lost'),
      { timeout: 20000 },
    );

    // A failed dynamic import is cached by the browser, so the in-code retry
    // does not re-request the chunk; one 404 is enough to reach the guard.
    assert.ok(chunkRequests >= 1, `chunk was requested (saw ${chunkRequests})`);
    assert.equal(navigations, 0, 'reload must not happen while unsaved work is blocked');

    // Monaco renders text into .view-lines spans (its textarea stays empty), so
    // read the rendered lines plus the dirty indicator on the tab.
    const bufferAfterBlock = await page.evaluate(() => {
      const lines = Array.from(document.querySelectorAll('.monaco-editor .view-lines'))
        .map((el) => el.textContent || '')
        .join('\n');
      const dirtyDot = document.querySelectorAll('[data-testid="tab-dirty-dot"]').length;
      return { lines, dirtyDot };
    });
    assert.ok(
      bufferAfterBlock.lines.includes('Z'),
      `unsaved editor buffer must survive the blocked recovery (saw ${JSON.stringify(bufferAfterBlock)})`,
    );
    assert.ok(bufferAfterBlock.dirtyDot > 0, 'unsaved indicator must still be shown');
    console.log('[STALE-CHUNK] PASS A: blocked reload, unsaved buffer preserved.');

    // ── Scenario B: with nothing unsaved, recovery reloads and clears caches ─
    // Restore IndexedDB, clear the dirty state by saving, and reset the cooldown.
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = window.__realIdbPut;
      sessionStorage.removeItem('gbcoder_chunk_recovery_at');
    });

    // Save the workspace so there is no unsaved work (Ctrl+S).
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(1200);

    const reloaded = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await dropFile(page, 'dropped.txt', 'hello');
    await reloaded;
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });

    const cacheState = await page.evaluate(async () => {
      const keys = await caches.keys();
      return {
        all: keys,
        // The stale cache seeded before recovery, plus any foreign cache.
        staleSeeded: keys.filter((k) => k.includes('example.test')),
        foreign: keys.filter((k) => k === 'marketing-site-v3'),
      };
    });
    assert.ok(
      cacheState.foreign.includes('marketing-site-v3'),
      'foreign cache must survive recovery',
    );
    assert.equal(
      cacheState.staleSeeded.length,
      0,
      `the stale GB Coder-owned cache must be cleared (still saw ${cacheState.staleSeeded.join(', ')})`,
    );
    console.log('[STALE-CHUNK] PASS B: recovery reloaded and cleared only the stale GB Coder cache.');
    console.log('[STALE-CHUNK] caches after recovery:', JSON.stringify(cacheState.all));

    // ── Missing asset must be a 404, never SPA HTML ──────────────────────────
    const res = await page.request.get(`${BASE}/app/assets/nonexistent-stale-chunk-000000.js`);
    assert.equal(res.status(), 404, 'missing /app/assets/* must return 404');
    const ct = res.headers()['content-type'] || '';
    assert.ok(!ct.includes('text/html'), `missing asset must not be HTML (got ${ct})`);
    console.log('[STALE-CHUNK] PASS C: missing asset returns 404, not SPA HTML.');

    console.log('\n[STALE-CHUNK] All browser checks passed.');
  } finally {
    try {
      if (context) await context.close();
    } catch {
      /* ignore */
    }
    try {
      if (server) server.kill();
    } catch {
      /* ignore */
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

run().catch((err) => {
  console.error('[STALE-CHUNK] FAILED:', err);
  process.exit(1);
});

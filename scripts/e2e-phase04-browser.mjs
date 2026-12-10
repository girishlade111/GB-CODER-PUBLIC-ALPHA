/**
 * Phase 04 Browser Smoke Suite (Chromium via Playwright + Vite Dev Server).
 *
 * Uses disposable IndexedDB & localStorage fixtures inside ephemeral contexts.
 * Run with: node scripts/e2e-phase04-browser.mjs
 */

import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const PORT = 4180;
const BASE_URL = `http://localhost:${PORT}`;

async function startDevServer() {
  const proc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--port', String(PORT), '--strictPort'],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, VITE_BASE_PATH: '/' },
    },
  );

  const startedAt = Date.now();
  while (Date.now() - startedAt < 45000) {
    if (proc.exitCode !== null) {
      throw new Error(`Vite exited early with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${BASE_URL}/app/projects`);
      if (res.ok) return proc;
    } catch {
      // Wait for Vite to bind
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  proc.kill();
  throw new Error('Vite dev server start timeout');
}

const seedIndexedDB = async (page, entries) => {
  await page.evaluate(async (items) => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) {
          const store = db.createObjectStore('projects', { keyPath: 'id' });
          store.createIndex('lastOpenedAt', 'lastOpenedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('projectFiles')) {
          const fstore = db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] });
          fstore.createIndex('projectId', 'projectId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        const pStore = tx.objectStore('projects');
        const fStore = tx.objectStore('projectFiles');
        for (const item of items) {
          pStore.put(item.record);
          for (const file of item.files) {
            fStore.put({ projectId: item.record.id, ...file });
          }
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, entries);
};

const readIndexedDBProject = async (page, projectId) => {
  return page.evaluate(async (id) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readonly');
        const pReq = tx.objectStore('projects').get(id);
        const fReq = tx.objectStore('projectFiles').index('projectId').getAll(id);
        tx.oncomplete = () => {
          db.close();
          resolve({ record: pReq.result || null, files: fReq.result || [] });
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
};

const server = await startDevServer();
const browser = await chromium.launch({ headless: true });

try {
  const results = [];

  // Scenario 1: Single-IDE Dashboard + New Static Project -> opens directly in VSCodeMode & executes without package.json
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (err) => console.error('[pageerror]', err));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('[console.error]', msg.text());
    });
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('[data-testid="project-dashboard"]');
    assert.equal(await page.locator('[data-testid="dashboard-editor-filter"]').count(), 0, 'Editor style filter must be removed');
    assert.equal(await page.locator('[data-testid="mobile-pane-toggle"]').count(), 0, 'Static Editor mobile bar must be removed');

    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-modal"]');
    assert.equal(await page.locator('[data-testid="new-project-style-plain"]').count(), 0, 'Static style option must be removed');
    assert.equal(await page.locator('[data-testid="new-project-style-vscode"]').count(), 0, 'Style selector must be removed');

    await page.fill('[data-testid="new-project-name"]', 'Smoke Static Site');
    await page.click('[data-testid="new-project-template-starter"]');
    await page.click('[data-testid="new-project-create"]');

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide$/, { timeout: 20000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await page.click('[data-testid="activity-bar-explorer"]');
    await page.waitForSelector('[data-testid="vscode-explorer-scroll"]', { timeout: 15000 });

    // Confirm preview renders either WebContainer dev server iframe or static fallback iframe cleanly
    const previewLocator = page.locator('[data-testid="preview-iframe"], [data-testid="static-fallback-preview-iframe"]').first();
    await previewLocator.waitFor({ state: 'visible', timeout: 30000 });
    // Verify static server frame actually loads HTML from the workspace
    await page.waitForFunction(() => {
      const iframe = document.querySelector('[data-testid="preview-iframe"], [data-testid="static-fallback-preview-iframe"]');
      if (!iframe) return false;
      if (iframe.getAttribute('data-testid') === 'static-fallback-preview-iframe') {
        return (iframe.getAttribute('srcdoc') || '').includes('Welcome to');
      }
      return Boolean(iframe.getAttribute('src'));
    }, { timeout: 20000 });

    const createdId = page.url().match(/\/app\/projects\/([^/]+)\/ide$/)?.[1];
    assert.ok(createdId, 'Must navigate to canonical IDE URL');
    const saved = await readIndexedDBProject(page, createdId);
    assert.equal(saved.record?.editorStyle, 'vscode');
    assert.ok(saved.files.some((f) => f.path === 'index.html'));
    results.push('1. Dashboard single-IDE UI + new static starter opens & renders in VSCodeMode');
    await context.close();
  }

  // Scenario 2: Ready-made plain website template opens directly in VSCodeMode
  {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });
    await page.click('[data-testid="dashboard-new-project"]');
    await page.waitForSelector('[data-testid="new-project-browse-templates"]');
    await page.click('[data-testid="new-project-browse-templates"]');
    await page.waitForSelector('[data-testid="template-selector-modal"]');

    const firstTemplateCard = page.locator('[data-testid^="template-select-btn-"]').first();
    await firstTemplateCard.waitFor({ state: 'visible', timeout: 15000 });
    await firstTemplateCard.click();

    await page.waitForSelector('[data-testid="template-confirm-create-btn"]', { timeout: 10000 });
    await page.click('[data-testid="template-confirm-create-btn"]');

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide$/, { timeout: 15000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    await page.click('[data-testid="activity-bar-explorer"]');
    await page.waitForSelector('[data-testid="vscode-explorer-scroll"]', { timeout: 15000 });
    const createdId = page.url().match(/\/app\/projects\/([^/]+)\/ide$/)?.[1];
    const saved = await readIndexedDBProject(page, createdId);
    assert.equal(saved.record?.editorStyle, 'vscode');
    const htmlFile = saved.files.find((f) => f.path === 'index.html');
    assert.ok(htmlFile && htmlFile.content.includes('<!DOCTYPE html>'));
    results.push('2. Ready-made website template creates runnable VSCodeMode workspace');
    await context.close();
  }

  // Scenario 3: Legacy plain project detection, export backup, non-destructive migration, incompatible recovery & existing vscode preservation
  {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded' });

    const legacyId = 'legacy-plain-smoke';
    const badId = 'legacy-bad-smoke';
    const existingVscodeId = 'existing-vscode-smoke';

    await seedIndexedDB(page, [
      {
        record: {
          id: legacyId,
          name: 'Legacy Blog Demo',
          createdAt: 1700000123456,
          lastOpenedAt: 1700000223456,
          editorStyle: 'plain',
          projectType: 'plain',
          fileCount: 4,
        },
        files: [
          { path: 'index.html', language: 'html', content: '<article><h1>Legacy Post</h1></article>' },
          { path: 'style.css', language: 'css', content: 'h1 { color: crimson; }' },
          { path: 'script.js', language: 'javascript', content: 'document.title = "Legacy";' },
          { path: 'logo.png', language: 'plaintext', content: 'iVBORw0KGgo=', encoding: 'base64' },
        ],
      },
      {
        record: {
          id: badId,
          name: 'Corrupt Legacy Path',
          createdAt: 1700000000001,
          lastOpenedAt: 1700000000002,
          editorStyle: 'plain',
          projectType: 'plain',
          fileCount: 1,
        },
        files: [
          { path: '../bad.js', language: 'javascript', content: 'console.log(1);' },
        ],
      },
      {
        record: {
          id: existingVscodeId,
          name: 'Existing VSCode App',
          createdAt: 1700000500000,
          lastOpenedAt: 1700000600000,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        },
        files: [
          { path: 'index.html', language: 'html', content: '<!DOCTYPE html><html><body><h1>VSCode Ready</h1></body></html>' },
        ],
      },
    ]);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="legacy-migration-banner"]');
    const bannerText = await page.locator('[data-testid="legacy-migration-banner"]').innerText();
    assert.ok(bannerText.includes('2 legacy Static Editor projects preserved'), `Unexpected banner: ${bannerText}`);

    // Trigger JSON download check
    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.click('[data-testid="legacy-export-json-first"]'),
    ]);
    assert.match(jsonDownload.suggestedFilename(), /-static-backup\.json$/);

    // Incompatible legacy project refuses without overwrite and offers recovery modal
    await page.locator(`[data-project-id="${badId}"] [data-testid="dashboard-open-project"]`).click();
    await page.waitForSelector('[data-testid="legacy-migration-recovery-modal"]');
    const badAfter = await readIndexedDBProject(page, badId);
    assert.equal(badAfter.record?.editorStyle, 'plain', 'Incompatible project must remain untouched');
    await page.click('[data-testid="legacy-recovery-dismiss"]');

    // Compatible legacy project migrates safely and opens in VSCodeMode
    await page.locator(`[data-project-id="${legacyId}"] [data-testid="dashboard-open-project"]`).click();
    await page.waitForURL(new RegExp(`/app/projects/${legacyId}/ide$`), { timeout: 15000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });
    await page.click('[data-testid="activity-bar-explorer"]');
    await page.waitForSelector('[data-testid="vscode-explorer-scroll"]', { timeout: 15000 });

    const migrated = await readIndexedDBProject(page, legacyId);
    assert.equal(migrated.record?.editorStyle, 'vscode');
    assert.equal(migrated.record?.createdAt, 1700000123456);
    assert.equal(migrated.files.find((f) => f.path === 'logo.png')?.encoding, 'base64');
    assert.match(migrated.files.find((f) => f.path === 'index.html')?.content ?? '', /\.\/style\.css/);

    // Legacy route /app/projects/:id/editor redirects safely to /app/projects/:id/ide
    await page.goto(`${BASE_URL}/app/projects/${existingVscodeId}/editor`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(new RegExp(`/app/projects/${existingVscodeId}/ide$`), { timeout: 15000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 25000 });

    results.push('3. Legacy migration, incompatible recovery modal, binary preservation & /editor->/ide redirect');
    await context.close();
  }

  // Scenario 4: Obsolete /app/editor (no pointer), retired /mpreview/:id & preserved /preview-popout
  {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(`${BASE_URL}/app/editor`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/app\/projects$/, { timeout: 10000 });
    await page.waitForSelector('[data-testid="project-dashboard"]');

    await page.goto(`${BASE_URL}/mpreview/abcdefghijklmnopqrstuvwxyz123456`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Legacy Mobile Preview Retired', { timeout: 15000 });

    await page.goto(`${BASE_URL}/preview-popout`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=GB Coder Live', { timeout: 15000 });

    await page.goto(`${BASE_URL}/preview/bad`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => document.body.innerText.includes('expired') || document.body.innerText.includes('Invalid'),
      { timeout: 15000 },
    );

    results.push('4. Legacy /app/editor fallback, retired /mpreview, preserved /preview/:id & /preview-popout verified');
    await context.close();
  }

  console.log('\nPhase 04 Browser Smoke Results:');
  for (const r of results) console.log('  PASS:', r);
} finally {
  await browser.close();
  server.kill();
}

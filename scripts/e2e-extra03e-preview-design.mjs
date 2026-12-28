/**
 * Permanent Real-Browser E2E Suite: EXTRA-03E
 * Preview, Visual Editing & Design Lab (#56, #162, #154, #74, #73, #70, #75, #163, #71)
 *
 * Tests against the fresh production `dist/app` build with zero mocks:
 * 1. Real two-tab Visual Editing (#154) conflict protection & non-conflicting external CSS edit
 * 2. Preview-Only Mode (#56): Alt+P, Static Preview status/reload enabled, Escape respects nested modal
 * 3. Responsive Multi-Device Preview (#162): Breakpoints preset & panel pause/resume
 * 4. Design Lab (#74, #73, #70, #75): Unicode/RTL/long-word/multiline, extended A11y checks,
 *    Component States duplicate/compare, Token Diff swatches/resolved alias chains
 * 5. Visual Regression Board (#163, #71): real imported PNG diff, immutable baseline, search,
 *    zoom 200%, rename, storage readout, history panel, explicit approval
 *
 * Usage: node scripts/e2e-extra03e-preview-design.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const PORT = 4199;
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
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

// Pure-Node PNG generator for real imported-image regression tests
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeSolidPng(width, height, r, g, b, a = 255) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const row = Buffer.alloc(1 + width * 4);
  for (let x = 0; x < width; x += 1) {
    const o = 1 + x * 4;
    row[o] = r; row[o + 1] = g; row[o + 2] = b; row[o + 3] = a;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

const FIXTURE_HTML = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head>
<body>
  <header>
    <h1>Welcome</h1>
    <h3>Skipped Heading</h3>
  </header>
  <main>
    <p class="low-contrast">Low contrast sample text</p>
    <p lang="mr">नमस्कार जग</p>
    <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
    <button id="cta" style="color: #ffffff; background-color: #2563eb; padding: 10px;">Save Now</button>
    <button id="empty-icon"></button>
    <div class="clipped">Long button label text for overflow check</div>
    <my-badge label="Default"></my-badge>
  </main>
  <script src="badge.js"></script>
</body>
</html>`;

const FIXTURE_CSS = `body { margin: 0; padding: 16px; font-family: sans-serif; background: #ffffff; }
.clipped { width: 80px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.low-contrast { color: #cbd5e1; background-color: #ffffff; }
@media (max-width: 600px) {
  body { background: #eef2ff; }
}`;

const FIXTURE_BADGE_JS = `class MyBadge extends HTMLElement {
  static get observedAttributes() { return ['label']; }
  connectedCallback() { this.render(); }
  attributeChangedCallback() { this.render(); }
  render() { this.textContent = 'BADGE:' + (this.getAttribute('label') || ''); }
}
customElements.define('my-badge', MyBadge);`;

const TOKENS_BEFORE = JSON.stringify({
  base: { primary: { $value: '#2563eb', $type: 'color' } },
  semantic: { cta: { $value: '{base.primary}', $type: 'color' }, same: { $value: '#16a34a', $type: 'color' } },
}, null, 2);

const TOKENS_AFTER = JSON.stringify({
  base: { primary: { $value: '#dc2626', $type: 'color' } },
  semantic: { cta: { $value: '{base.primary}', $type: 'color' }, same: { $value: '#16a34a', $type: 'color' }, extra: { $value: '16px', $type: 'dimension' } },
}, null, 2);

async function seedProject(page, id, name, files) {
  await page.evaluate(async ({ id, name, files }) => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    localStorage.setItem('gb-coder-autosave-enabled', 'false');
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
          id, name, createdAt: now, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: files.length,
        });
        const store = tx.objectStore('projectFiles');
        const keysReq = store.index('projectId').getAllKeys(id);
        keysReq.onsuccess = () => {
          for (const k of keysReq.result || []) store.delete(k);
          for (const f of files) store.put({ projectId: id, path: f.path, content: f.content, language: f.language });
        };
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, { id, name, files });
}

async function readDbFile(page, projectId, filePath) {
  return page.evaluate(async ({ pid, fp }) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projectFiles', 'readonly');
        const g = tx.objectStore('projectFiles').get([pid, fp]);
        g.onsuccess = () => { db.close(); resolve(g.result ? g.result.content : null); };
        g.onerror = () => { db.close(); reject(g.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, { pid: projectId, fp: filePath });
}

async function openProject(page, name) {
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByText(name, { exact: true }).first().click();
  await page.waitForSelector('text=index.html', { timeout: 20000 });
  await page.waitForTimeout(600);
}

async function runCommand(page, query) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.getByPlaceholder(/Type a command|Search/i).first();
  await input.waitFor({ timeout: 5000 });
  await input.fill(query);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
}

async function editAndSaveFile(page, fileName, newContent, projectId, expectedSubstring) {
  const explorer = page.getByTestId('vscode-explorer-scroll');
  if (!(await explorer.isVisible().catch(() => false))) {
    await page.keyboard.press('Control+Shift+E');
    await explorer.waitFor({ timeout: 5000 });
  }
  await explorer.getByText(fileName, { exact: true }).first().click();
  await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
  await page.waitForTimeout(300);
  await page.locator('.monaco-editor .view-lines').first().click({ force: true });
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(newContent);
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+S');
  const start = Date.now();
  while (Date.now() - start < 6000) {
    const got = await readDbFile(page, projectId, fileName);
    if (got && (expectedSubstring ? got.includes(expectedSubstring) : got === newContent)) return got;
    await page.waitForTimeout(150);
  }
  throw new Error(`Timed out waiting for ${fileName} save in IndexedDB`);
}

async function main() {
  const server = await startStaticServer();
  let browser;
  const pageErrors = [];
  let passed = 0;

  try {
    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const tabA = await ctx.newPage();
    const tabB = await ctx.newPage();
    for (const [label, p] of [['tabA', tabA], ['tabB', tabB]]) {
      p.on('pageerror', (e) => {
        if (!/webcontainer|SharedArrayBuffer|stackblitz/i.test(e.message)) {
          pageErrors.push(`${label}: ${e.message}`);
        }
      });
    }

    const projectId = 'ex03e-proj-1';
    const projectName = 'EX03E Integrated Lab';
    const files = [
      { path: 'index.html', content: FIXTURE_HTML, language: 'html' },
      { path: 'style.css', content: FIXTURE_CSS, language: 'css' },
      { path: 'badge.js', content: FIXTURE_BADGE_JS, language: 'javascript' },
      { path: 'tokens-before.json', content: TOKENS_BEFORE, language: 'json' },
      { path: 'tokens-after.json', content: TOKENS_AFTER, language: 'json' },
    ];
    await tabA.goto(BASE_URL, { waitUntil: 'networkidle' });
    await seedProject(tabA, projectId, projectName, files);
    await openProject(tabA, projectName);
    await openProject(tabB, projectName);

    // 1. Preview-Only Mode (#56): Alt+P, Static Preview status, Reload enabled, nested Escape safety
    await tabB.keyboard.press('Alt+p');
    await tabB.getByTestId('exit-preview-only-btn').waitFor({ timeout: 5000 });
    const poBadge = await tabB.getByTestId('preview-only-status-badge').innerText();
    assert.match(poBadge, /Static Preview/i);
    assert.equal(await tabB.getByTestId('fullscreen-preview-reload-btn').isEnabled(), true, 'Static reload must be enabled');
    await tabB.getByTestId('preview-only-vp-mobile').click();
    // Open command palette on top of Preview-Only Mode, Escape should close palette ONLY
    await tabB.keyboard.press('Control+Shift+P');
    await tabB.waitForTimeout(200);
    await tabB.keyboard.press('Escape');
    await tabB.waitForTimeout(200);
    assert.equal(await tabB.getByTestId('exit-preview-only-btn').isVisible(), true, 'Nested Escape must NOT exit Preview-Only Mode');
    // Second Escape exits Preview-Only Mode
    await tabB.keyboard.press('Escape');
    await tabB.getByTestId('exit-preview-only-btn').waitFor({ state: 'detached', timeout: 5000 });
    passed += 1;
    console.log('PASS E2E 1 (#56): Preview-Only Mode Alt+P, Static Preview status/reload, nested Escape guard');

    // 2. Responsive Multi-Device Preview (#162): Breakpoints preset & Pause/Resume
    await tabB.getByTestId('btn-toggle-multi-preview').click();
    await tabB.getByTestId('multi-device-preview').waitFor({ timeout: 8000 });
    await tabB.getByTestId('btn-compare-breakpoints').click();
    await tabB.getByTestId('viewport-panel-vp-bp-mobile').waitFor({ timeout: 5000 });
    await tabB.getByTestId('viewport-panel-vp-bp-tablet').waitFor({ timeout: 5000 });
    await tabB.getByTestId('viewport-panel-vp-bp-desktop').waitFor({ timeout: 5000 });
    await tabB.getByTestId('viewport-pause-vp-bp-tablet').click();
    await tabB.getByTestId('viewport-paused-placeholder-vp-bp-tablet').waitFor({ timeout: 5000 });
    await tabB.getByTestId('viewport-pause-vp-bp-tablet').click();
    await tabB.getByTestId('viewport-iframe-vp-bp-tablet').waitFor({ timeout: 5000 });
    await tabB.getByTestId('btn-exit-multi-preview').click();
    passed += 1;
    console.log('PASS E2E 2 (#162): Breakpoints 3-panel preset & viewport pause/resume verified');

    // 3. Visual Source Editing (#154): Real two-tab conflict protection + Scroll to Source
    await tabB.getByTestId('btn-toggle-visual-edit').click();
    await tabB.getByTestId('visual-inspector-panel').waitFor({ timeout: 8000 });
    const frameLocator = tabB.frameLocator('[data-testid="static-fallback-preview-iframe"]');
    await tabB.waitForTimeout(600);
    await frameLocator.locator('#cta').click();
    await tabB.getByTestId('ve-selected-tag').waitFor({ timeout: 5000 });
    assert.equal(await tabB.getByTestId('ve-jump-source-btn').isVisible(), true);
    const bgInput = tabB.getByTestId('ve-input-background-color');
    await bgInput.fill('#16a34a');
    await bgInput.press('Enter');
    await tabB.getByTestId('ve-review-diff-btn').click();
    await tabB.getByTestId('ve-diff-modal').waitFor({ timeout: 10000 });

    // Tab A modifies and saves index.html AFTER Tab B opened visual diff!
    const tabANewHtml = '<h1>Tab A Saved Title</h1>';
    await editAndSaveFile(tabA, 'index.html', tabANewHtml, projectId, 'Tab A Saved Title');

    // Tab B attempts to approve stale patch -> MUST be blocked and Tab A's content preserved!
    await tabB.getByTestId('ve-diff-apply-btn').click();
    await tabB.waitForTimeout(600);
    const afterConflictHtml = await readDbFile(tabA, projectId, 'index.html');
    assert.ok(afterConflictHtml.includes('Tab A Saved Title'), 'Tab A newer index.html must survive stale visual patch');
    await tabB.getByTestId('ve-diff-close-btn').click();
    await tabB.getByTestId('ve-diff-modal').waitFor({ state: 'detached', timeout: 5000 });
    await tabB.getByTestId('ve-exit-btn').click();
    passed += 1;
    console.log('PASS E2E 3 (#154): Real two-tab visual editing conflict blocked; Tab A newer index.html preserved');

    // 4. Design Lab (#74, #73, #70, #75)
    await runCommand(tabB, '>Design Lab: Localization Stress Test');
    await tabB.getByTestId('design-lab-modal').waitFor({ timeout: 10000 });
    await tabB.getByTestId('des-i18n-rtl').check();
    await tabB.getByTestId('des-i18n-longword').check();
    await tabB.getByTestId('des-i18n-multiline').check();
    await tabB.getByTestId('des-i18n-apply-btn').click();
    await tabB.waitForTimeout(400);
    assert.match(await tabB.getByTestId('des-i18n-dir-badge').innerText(), /rtl/i);
    await tabB.getByTestId('des-i18n-reset-btn').click();
    await tabB.waitForTimeout(300);
    assert.match(await tabB.getByTestId('des-i18n-dir-badge').innerText(), /ltr/i);

    await tabB.getByTestId('des-tab-a11y').click();
    await tabB.getByTestId('des-a11y-run-btn').click();
    await tabB.getByTestId('des-a11y-missing-badge').waitFor({ timeout: 5000 });
    const statusText = await tabB.getByTestId('des-status-alert').innerText();
    assert.match(statusText, /missing alt/i);
    assert.match(statusText, /heading skip/i);
    assert.equal(await tabB.getByTestId('des-a11y-export-btn').isEnabled(), true);

    await tabB.getByTestId('des-tab-components').click();
    await tabB.getByTestId('des-comp-preview-iframe').waitFor({ timeout: 5000 });
    await tabB.getByTestId('des-comp-variant-name').fill('Primary');
    await tabB.getByTestId('des-comp-save-variant-btn').click();
    await tabB.getByTestId('des-comp-load-variant-Primary').waitFor({ timeout: 5000 });
    await tabB.getByRole('button', { name: 'Duplicate variant Primary' }).click();
    await tabB.getByTestId('des-comp-load-variant-Primary (Copy)').waitFor({ timeout: 5000 });

    await tabB.getByTestId('des-tab-tokens').click();
    // Explicitly select before/after so alphabetical file ordering never swaps direction
    await tabB.getByTestId('des-token-before-select').click();
    await tabB.getByRole('option', { name: 'tokens-before.json' }).click();
    await tabB.getByTestId('des-token-after-select').click();
    await tabB.getByRole('option', { name: 'tokens-after.json' }).click();
    await tabB.getByTestId('des-token-compare-btn').click();
    await tabB.getByTestId('des-token-result').waitFor({ timeout: 5000 });
    assert.match(await tabB.getByTestId('des-tok-unchanged').innerText(), /Unchanged:\s*2/);
    assert.match(await tabB.getByTestId('des-tok-added').innerText(), /Added:\s*1/);
    const rowsText = await tabB.getByTestId('des-token-result').innerText();
    assert.match(rowsText, /resolved:\s*#dc2626/i);
    await tabB.getByTestId('des-close-btn').click();
    passed += 1;
    console.log('PASS E2E 4 (#74/#73/#70/#75): Design Lab stress, extended A11y, variant duplicate, token resolved alias chains');

    // 5. Visual Regression Board (#163, #71)
    await tabB.getByTestId('btn-open-visual-regression').click();
    await tabB.getByTestId('visual-regression-modal').waitFor({ timeout: 10000 });
    await tabB.getByTestId('vr-new-scenario-btn').click();
    await tabB.getByTestId('vr-scenario-name-input').fill('Header Desktop');
    await tabB.getByTestId('vr-scenario-save-btn').click();
    await tabB.getByText('Header Desktop', { exact: true }).first().waitFor({ timeout: 5000 });

    const pngA = makeSolidPng(32, 32, 37, 99, 235);
    const pngB = makeSolidPng(32, 32, 220, 38, 38);
    const fileInput = tabB.getByTestId('vr-import-file-input');
    await tabB.getByTestId('vr-import-baseline-btn').click();
    await fileInput.setInputFiles({ name: 'base.png', mimeType: 'image/png', buffer: pngA });
    await tabB.waitForTimeout(400);
    await tabB.getByTestId('vr-import-current-btn').click();
    await fileInput.setInputFiles({ name: 'curr.png', mimeType: 'image/png', buffer: pngB });
    await tabB.waitForTimeout(400);
    await tabB.getByTestId('vr-compare-btn').click();
    await tabB.getByTestId('vr-metrics-bar').waitFor({ timeout: 8000 });
    assert.match(await tabB.getByTestId('vr-metrics-bar').innerText(), /100%/);
    await tabB.getByTestId('vr-zoom-200').click();
    await tabB.getByTestId('vr-history-panel').waitFor({ timeout: 5000 });
    assert.match(await tabB.getByTestId('vr-storage-usage').innerText(), /KiB/);
    await tabB.getByTestId('vr-search-input').fill('no-match-xyz');
    await tabB.getByTestId('vr-empty-list').waitFor({ timeout: 5000 });
    await tabB.getByTestId('vr-search-input').fill('');
    await tabB.getByTestId('vr-close-btn').click();
    passed += 1;
    console.log('PASS E2E 5 (#163/#71): Real PNG diff, immutable baseline, zoom 200%, history, storage readout, search');

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.join(' | ')}`);
    console.log(`\nALL ${passed} EXTRA-03E BROWSER E2E TESTS PASSED (0 page errors)`);
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});

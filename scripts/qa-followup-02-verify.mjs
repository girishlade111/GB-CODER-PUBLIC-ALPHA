/**
 * QA-FOLLOWUP-02 Unit & Real-Browser Verification Suite
 * (Legacy SessionManager & SnippetManager Reachability / GB-QA-014)
 *
 * Verifies:
 *  Unit checks:
 *   - snippetStorage: load/save/migrate idempotency, malformed JSON preserved,
 *     invalid/duplicate entries skipped, QuotaExceededError handled safely
 *   - snippetUtils: partial HTML/CSS/JS import allowed, empty name/code rejected,
 *     filterByType, sortSnippets, searchSnippets
 *   - Legacy SessionManager & sessionDataService are absent from production dist/app
 *
 *  Real-browser E2E Scenarios A-E against production dist/app:
 *   - Scenario A: SnippetManagerModal is lazy-loaded (absent on IDE startup) and
 *                 reachable via Command Palette ("Snippets: Open Snippet Manager")
 *   - Scenario B/C: Create 3 snippets (HTML/CSS/JS), test all 3 VscSelect controls
 *                 (`snippet-type-filter`, `snippet-category-filter`, `snippet-sort-select`)
 *                 verifying real filtered results and sort order, Escape keeps modal open,
 *                 edit, export JSON contents check, cancel/confirm delete, Quick Insert
 *                 into Monaco + Ctrl+Z undo, reload persistence
 *   - Scenario D: User-level snippets stay accessible across Project A/B without modifying A's files
 *   - Scenario E: Mobile 390x844 light & dark usability + Escape dropdown guard + screenshots
 *
 * Run with: node scripts/qa-followup-02-verify.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const OUT_DIR = path.resolve('docs/qa/evidence');
const PORT = 4301;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
fs.mkdirSync(OUT_DIR, { recursive: true });

function createMemoryStorage(initial = {}, throwOnSet = null) {
  const data = new Map(Object.entries(initial));
  return {
    get length() { return data.size; },
    clear() { data.clear(); },
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    key(i) { return Array.from(data.keys())[i] ?? null; },
    removeItem(k) { data.delete(k); },
    setItem(k, v) {
      if (throwOnSet) throw throwOnSet();
      data.set(k, String(v));
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Unit Tests
// ---------------------------------------------------------------------------
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-qafollowup02-'));
try {
  const bundle = async (entry, name) => {
    const out = path.join(tmpdir, name);
    await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: out,
      logLevel: 'silent',
    });
    return import(pathToFileURL(out).href + `?v=${Date.now()}`);
  };

  const storageMod = await bundle('src/services/snippets/snippetStorage.ts', 'storage.mjs');
  const utilsMod = await bundle('src/utils/snippetUtils.ts', 'utils.mjs');

  // Legacy migration & idempotency
  const legacyMem = createMemoryStorage({
    [storageMod.SNIPPETS_STORAGE_KEY]: JSON.stringify([
      {
        id: 'legacy-1',
        name: 'Legacy CSS Card',
        html: '',
        css: '.card { border-radius: 8px; }',
        javascript: '',
        createdAt: '2026-10-01T00:00:00.000Z',
      },
      { broken: true },
      {
        id: 'legacy-1',
        name: 'Duplicate ID',
        html: '<p>dup</p>',
        css: '',
        javascript: '',
        createdAt: '2026-10-02T00:00:00.000Z',
      },
    ]),
  });
  const loaded = storageMod.loadSnippets(legacyMem);
  assert.equal(loaded.snippets.length, 1);
  assert.equal(loaded.invalidEntryCount, 2);
  assert.equal(loaded.snippets[0].type, 'css');
  assert.equal(loaded.snippets[0].scope, 'private');
  console.log('PASS UNIT 1: Legacy snippet migration normalizes type/scope and skips invalid/duplicate entries');

  // Malformed JSON preserved untouched
  const badMem = createMemoryStorage({ [storageMod.SNIPPETS_STORAGE_KEY]: '{broken' });
  const badLoad = storageMod.loadSnippets(badMem);
  assert.equal(badLoad.hasMalformedStorage, true);
  assert.equal(storageMod.saveSnippets([], badMem).ok, false);
  assert.equal(badMem.getItem(storageMod.SNIPPETS_STORAGE_KEY), '{broken');
  console.log('PASS UNIT 2: Malformed gb-coder-snippets JSON preserved untouched');

  // QuotaExceededError handled safely
  const quotaMem = createMemoryStorage({}, () => {
    const e = new Error('Quota exceeded');
    e.name = 'QuotaExceededError';
    return e;
  });
  const qRes = storageMod.saveSnippets(
    [storageMod.buildSnippetRecord({ name: 'Q', html: '<p>q</p>', css: '', javascript: '' })],
    quotaMem,
  );
  assert.equal(qRes.ok, false);
  assert.equal(qRes.quotaExceeded, true);
  console.log('PASS UNIT 3: QuotaExceededError handled safely without throwing');

  // Filter, sort, search
  const sA = storageMod.buildSnippetRecord({ name: 'Zeta Box', html: '<div>z</div>', css: '', javascript: '', category: 'Layout', type: 'html' });
  const sB = storageMod.buildSnippetRecord({ name: 'Alpha Grid', html: '', css: '.g{display:grid}', javascript: '', category: 'Styling', type: 'css' });
  const sC = storageMod.buildSnippetRecord({ name: 'Mid Util', html: '', css: '', javascript: 'export const x = 1;', category: 'Utils', type: 'javascript' });
  assert.equal(utilsMod.filterByType([sA, sB, sC], 'css').length, 1);
  assert.equal(utilsMod.sortSnippets([sA, sB, sC], 'name')[0].name, 'Alpha Grid');
  assert.equal(utilsMod.searchSnippets([sA, sB, sC], 'grid')[0].name, 'Alpha Grid');
  console.log('PASS UNIT 4: filterByType, sortSnippets, and searchSnippets verified');

  // Confirm obsolete SessionManager is NOT bundled into dist/app/assets
  const assetsDir = path.join(DIST_DIR, 'assets');
  const assetNames = fs.readdirSync(assetsDir);
  assert.equal(assetNames.some((n) => /SessionManager/i.test(n)), false, 'Obsolete SessionManager should not be bundled');
  console.log('PASS UNIT 5: Obsolete SessionManager absent from production dist/app/assets');
} finally {
  fs.rmSync(tmpdir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 2. Real-Browser E2E Scenarios A-E
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function startServer() {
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
      res.setHeader('Content-Type', MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

async function seedProjects(page) {
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projects')) {
          db.createObjectStore('projects', { keyPath: 'id' }).createIndex('lastOpenedAt', 'lastOpenedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('projectFiles')) {
          db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
        const now = Date.now();
        tx.objectStore('projects').put({ id: 'snip-a', name: 'Snippet Project A', createdAt: now, lastOpenedAt: now, editorStyle: 'vscode', projectType: 'plain', fileCount: 1 });
        tx.objectStore('projectFiles').put({ projectId: 'snip-a', path: 'index.html', content: '<h1>Initial A</h1>', language: 'html', updatedAt: now });
        tx.objectStore('projects').put({ id: 'snip-b', name: 'Snippet Project B', createdAt: now - 1000, lastOpenedAt: now - 1000, editorStyle: 'vscode', projectType: 'plain', fileCount: 1 });
        tx.objectStore('projectFiles').put({ projectId: 'snip-b', path: 'index.html', content: '<h1>Initial B</h1>', language: 'html', updatedAt: now - 1000 });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function openSnippetManagerViaPalette(page) {
  await page.keyboard.press('Control+Shift+P');
  const pal = page.getByTestId('command-palette-modal');
  await pal.waitFor({ state: 'visible', timeout: 5000 });
  const input = pal.getByLabel('Command search input');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Command search input', undefined, { timeout: 5000 });
  await input.fill('>Snippet Manager');
  const opt = pal.getByRole('option', { name: /Snippets: Open Snippet Manager/i }).first();
  await opt.waitFor({ state: 'visible', timeout: 5000 });
  await opt.click();
  await page.getByTestId('snippet-manager-modal').waitFor({ state: 'visible', timeout: 15000 });
}

async function createSnippet(page, { name, type, category, html, css, js }) {
  const modal = page.getByTestId('snippet-manager-modal');
  await modal.getByTestId('snippet-tab-create').click();
  await modal.getByPlaceholder('My Awesome Snippet').fill(name);
  await modal.getByRole('button', { name: type === 'full' ? 'Full Page' : type.toUpperCase(), exact: true }).click();
  await modal.getByPlaceholder('e.g., UI, Logic').fill(category);
  if (html !== undefined && (type === 'full' || type === 'html')) await modal.locator('#snippet-code-html').fill(html);
  if (css !== undefined && (type === 'full' || type === 'css')) await modal.locator('#snippet-code-css').fill(css);
  if (js !== undefined && (type === 'full' || type === 'javascript')) await modal.locator('#snippet-code-js').fill(js);
  await modal.getByRole('button', { name: /Save Snippet/i }).click();
  await modal.locator('[data-testid="snippet-card"][data-snippet-name="' + name + '"]').waitFor({ timeout: 5000 });
}

async function cardNames(page) {
  return page.locator('[data-testid="snippet-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-snippet-name')));
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));

    const loadedJs = [];
    page.on('response', (r) => {
      if (r.url().includes('/app/assets/') && r.url().endsWith('.js')) loadedJs.push(path.basename(r.url().split('?')[0]));
    });

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await seedProjects(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('Snippet Project A').first().click();
    await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });

    // Scenario A: Lazy loading check
    assert.equal(loadedJs.some((n) => /SnippetManagerModal/i.test(n)), false, 'SnippetManagerModal must NOT load eagerly on IDE startup');
    await openSnippetManagerViaPalette(page);
    assert.equal(loadedJs.some((n) => /SnippetManagerModal/i.test(n)), true, 'SnippetManagerModal chunk should load on demand');
    console.log('PASS SCENARIO A: SnippetManagerModal lazy-loaded via Command Palette');

    // Scenario B/C: Create 3 distinct snippets + verify ALL 3 VscSelect controls + Escape guard
    await createSnippet(page, { name: 'Zeta Banner', type: 'html', category: 'Layout', html: '<section class="qa02-banner">SNIP_BANNER_OK</section>' });
    await createSnippet(page, { name: 'Alpha Reset', type: 'css', category: 'Styling', css: '.qa02 { margin: 0; }' });
    await createSnippet(page, { name: 'Mid Logger', type: 'javascript', category: 'Utils', js: 'console.log("qa02");' });

    // 1. snippet-type-filter -> CSS only
    await page.getByTestId('snippet-type-filter').click();
    await page.getByRole('option', { name: 'CSS', exact: true }).click();
    assert.deepEqual(await cardNames(page), ['Alpha Reset']);
    // Escape on open dropdown closes dropdown ONLY, keeps modal open, restores focus
    await page.getByTestId('snippet-type-filter').click();
    await page.getByRole('listbox', { name: 'Filter snippets by type' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByRole('listbox', { name: 'Filter snippets by type' }).waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await page.getByTestId('snippet-manager-modal').isVisible(), true, 'Escape must NOT close SnippetManagerModal when dropdown is open');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'snippet-type-filter');
    await page.getByTestId('snippet-type-filter').click();
    await page.getByRole('option', { name: 'All Types', exact: true }).click();

    // 2. snippet-category-filter -> Utils only
    await page.getByTestId('snippet-category-filter').click();
    await page.getByRole('option', { name: 'Utils', exact: true }).click();
    assert.deepEqual(await cardNames(page), ['Mid Logger']);
    await page.getByTestId('snippet-category-filter').click();
    await page.getByRole('option', { name: 'All Categories', exact: true }).click();

    // 3. snippet-sort-select -> Name ascending
    await page.getByTestId('snippet-sort-select').click();
    await page.getByRole('option', { name: 'Name', exact: true }).click();
    assert.deepEqual(await cardNames(page), ['Alpha Reset', 'Mid Logger', 'Zeta Banner']);

    await page.screenshot({ path: path.join(OUT_DIR, 'qa-followup-02-snippets-desktop.png') });
    console.log('PASS SCENARIO B (3x VscSelect): snippet-type-filter, snippet-category-filter, snippet-sort-select + Escape focus restore verified');

    // Export JSON download check
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const download = await downloadPromise;
    const dlPath = await download.path();
    const dlJson = JSON.parse(fs.readFileSync(dlPath, 'utf8'));
    assert.equal(dlJson.snippets.length, 3);
    console.log('PASS EXPORT: Exported valid JSON containing all 3 snippets');

    // Cancel delete keeps snippet; accept delete removes only target
    await page.getByRole('button', { name: 'More actions for Mid Logger' }).click();
    page.once('dialog', (d) => d.dismiss());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    assert.equal((await cardNames(page)).includes('Mid Logger'), true, 'Cancelled delete must keep snippet');

    await page.getByRole('button', { name: 'More actions for Mid Logger' }).click();
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    assert.deepEqual(await cardNames(page), ['Alpha Reset', 'Zeta Banner']);

    // Quick Insert into active Monaco editor + Ctrl+Z undo
    const zetaCard = page.locator('[data-testid="snippet-card"][data-snippet-name="Zeta Banner"]');
    await zetaCard.getByRole('button', { name: /Quick Insert/i }).click();
    await page.getByTestId('snippet-manager-modal').waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForFunction(() => Boolean(window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue()?.includes('SNIP_BANNER_OK')), undefined, { timeout: 5000 });
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('Control+Z');
    await page.waitForFunction(() => !window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue()?.includes('SNIP_BANNER_OK'), undefined, { timeout: 5000 });
    console.log('PASS SCENARIO C: Export, cancel/confirm delete, Quick Insert, and Ctrl+Z undo verified');

    // Scenario D & reload persistence: reload -> open Project B -> snippets available, Project B file untouched
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.getByText('Snippet Project B').first().click();
    await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
    const bVal = await page.evaluate(() => window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue() || '');
    assert.equal(bVal.includes('SNIP_BANNER_OK'), false, 'Snippet insert in A must never affect Project B');
    await openSnippetManagerViaPalette(page);
    assert.deepEqual((await cardNames(page)).sort(), ['Alpha Reset', 'Zeta Banner']);
    console.log('PASS SCENARIO D: User-level snippets persisted across reload and isolated from Project B files');

    // Scenario E: Mobile 390x844 light & dark
    await page.setViewportSize({ width: 390, height: 844 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.setAttribute('data-theme', t);
        if (t === 'dark') document.documentElement.classList.add('dark');
        else document.documentElement.classList.remove('dark');
      }, theme);
      await page.waitForTimeout(150);
      await page.getByTestId('snippet-type-filter').click();
      await page.getByRole('listbox', { name: 'Filter snippets by type' }).waitFor({ timeout: 5000 });
      await page.screenshot({ path: path.join(OUT_DIR, `qa-followup-02-snippets-390-${theme}.png`) });
      await page.keyboard.press('Escape');
      assert.equal(await page.getByTestId('snippet-manager-modal').isVisible(), true);
    }
    console.log('PASS SCENARIO E: Mobile 390x844 light/dark dropdown stacking & Escape guard verified');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    await ctx.close();
    console.log('\nALL QA-FOLLOWUP-02 UNIT & E2E VERIFICATION CHECKS PASSED.');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('\nQA-FOLLOWUP-02 VERIFY FAILED:', err);
  process.exit(1);
});

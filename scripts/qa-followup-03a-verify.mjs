/**
 * QA-FOLLOWUP-03A Verification Suite
 * (Snippet Manager Hardening & Remaining Test Integrity)
 *
 * Covers:
 *  - Unit tests: validateSnippetMutationScope (project/file/model URI/disposed guards),
 *    zero async waitForFunction predicates in scripts/*.mjs, legacy SessionManager absent from dist.
 *  - Polling integrity regression test: proves deterministic Node-side polling does NOT
 *    false-pass on a false async condition, passes only when true, and fails with diagnostics on timeout.
 *  - Scenario A: Accessible modal, tablist/tab/tabpanel/roving tabIndex/Arrow/Home/End,
 *    list/grid aria-label & aria-pressed, Tab/Shift+Tab focus trap, VscSelect Escape guard, focus restore.
 *  - Scenario B: Import single-language CSS JSON, reject malformed JSON, Copy, Edit,
 *    "Replace Current File" naming (no "Replace All"), accessible confirm dialog Cancel/Confirm + Ctrl+Z undo.
 *  - Scenario C: Quick Insert + Project A/B isolation + Project switch race cancels pending replacement.
 *  - Scenario D: Desktop 1280x800 & mobile 390x844 light/dark themes, dropdown stacking, screenshots.
 *  - Scenario E: Live offline Prepare -> setOffline(true) -> lazy-open SnippetManagerModal offline
 *    -> create snippet offline -> reload offline -> verify persistence & untouched project file.
 *
 * Run with: node scripts/qa-followup-03a-verify.mjs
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
const PORT = 4307;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
fs.mkdirSync(OUT_DIR, { recursive: true });

async function pollUntil(checkFn, { timeoutMs = 5000, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastResult = null;
  let attempts = 0;
  while (Date.now() < deadline) {
    attempts += 1;
    lastResult = await checkFn();
    if (lastResult === true || (lastResult && typeof lastResult === 'object' && lastResult.ok === true)) {
      return { ok: true, attempts, lastResult };
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const err = new Error(`Timed out after ${timeoutMs}ms (${attempts} attempts) waiting for ${label}; last=${JSON.stringify(lastResult)}`);
  err.code = 'POLL_TIMEOUT';
  throw err;
}

// ---------------------------------------------------------------------------
// 1. Unit & Static Integrity Tests
// ---------------------------------------------------------------------------
const tmpdir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-qafollowup03a-'));
try {
  const out = path.join(tmpdir, 'storage.mjs');
  await build({
    entryPoints: ['src/services/snippets/snippetStorage.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: out,
    logLevel: 'silent',
  });
  const storageMod = await import(pathToFileURL(out).href + `?v=${Date.now()}`);
  const validate = storageMod.validateSnippetMutationScope;

  assert.equal(
    validate(
      { originProjectId: 'proj-a', targetPath: 'index.html', modelUri: 'inmemory://proj-a/index.html' },
      { activeProjectId: 'proj-a', activePath: 'index.html', requireActivePathMatch: true, modelUri: 'inmemory://proj-a/index.html', isModelDisposed: false },
    ).allowed,
    true,
  );
  assert.equal(
    validate(
      { originProjectId: 'proj-a', targetPath: 'index.html' },
      { activeProjectId: 'proj-b', activePath: 'index.html' },
    ).reason,
    'project-mismatch',
  );
  assert.equal(
    validate(
      { originProjectId: 'proj-a', targetPath: '' },
      { activeProjectId: 'proj-a' },
    ).reason,
    'missing-target',
  );
  assert.equal(
    validate(
      { originProjectId: 'proj-a', targetPath: 'index.html' },
      { activeProjectId: 'proj-a', activePath: 'style.css', requireActivePathMatch: true },
    ).reason,
    'active-file-mismatch',
  );
  assert.equal(
    validate(
      { originProjectId: 'proj-a', targetPath: 'index.html' },
      { activeProjectId: 'proj-a', activePath: 'index.html', isModelDisposed: true },
    ).reason,
    'model-disposed',
  );
  assert.equal(
    validate(
      { originProjectId: 'proj-a', targetPath: 'index.html', modelUri: 'inmemory://proj-a/index.html' },
      { activeProjectId: 'proj-a', activePath: 'index.html', modelUri: 'inmemory://proj-a/other.html' },
    ).reason,
    'model-uri-mismatch',
  );
  console.log('PASS UNIT 1: validateSnippetMutationScope guards verified (6/6 cases)');

  // Zero async waitForFunction predicates remaining in scripts/*.mjs
  const asyncMatches = [];
  for (const file of fs.readdirSync('scripts').filter((f) => f.endsWith('.mjs'))) {
    const src = fs.readFileSync(path.join('scripts', file), 'utf8');
    const re = /waitForFunction\s*\(\s*async\b/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const line = src.slice(0, m.index).split('\n').length;
      asyncMatches.push(`${file}:${line}`);
    }
  }
  assert.deepEqual(asyncMatches, [], `Unexpected async waitForFunction found: ${asyncMatches.join(', ')}`);
  console.log('PASS UNIT 2: Zero async waitForFunction predicates across scripts/*.mjs');

  // Legacy SessionManager & unscoped keys absent from production bundle
  const assetsDir = path.join(DIST_DIR, 'assets');
  const assetFiles = fs.readdirSync(assetsDir);
  assert.equal(assetFiles.some((n) => /SessionManager|sessionDataService/i.test(n)), false);
  for (const f of assetFiles.filter((n) => n.endsWith('.js'))) {
    const content = fs.readFileSync(path.join(assetsDir, f), 'utf8');
    assert.equal(content.includes('console-current-session'), false, `Legacy key leaked in ${f}`);
    assert.equal(content.includes('console-saved-sessions'), false, `Legacy key leaked in ${f}`);
  }
  console.log('PASS UNIT 3: Legacy SessionManager and unscoped storage keys absent from dist/app/assets');

  // Poll integrity tests
  let flip = false;
  setTimeout(() => { flip = true; }, 120);
  const t0 = Date.now();
  const res = await pollUntil(async () => {
    await new Promise((r) => setTimeout(r, 15));
    return flip;
  }, { timeoutMs: 2000, intervalMs: 25, label: 'delayed-flip' });
  assert.equal(res.ok, true);
  assert.ok(Date.now() - t0 >= 100, 'pollUntil must not pass prematurely before async condition turns true');

  let threw = false;
  try {
    await pollUntil(async () => ({ ok: false, state: 'still-pending' }), { timeoutMs: 120, intervalMs: 25, label: 'never-true' });
  } catch (err) {
    threw = err.code === 'POLL_TIMEOUT' && err.message.includes('never-true') && err.message.includes('still-pending');
  }
  assert.equal(threw, true, 'pollUntil must fail with actionable diagnostics on timeout');
  console.log('PASS UNIT 4: Async polling helper rejects false-pass and reports actionable timeout diagnostics');
} finally {
  fs.rmSync(tmpdir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 2. HTTP Server for production dist/app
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

async function seedProjects(page, projects) {
  await page.evaluate(async (items) => {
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
        items.forEach((p, idx) => {
          tx.objectStore('projects').put({
            id: p.id,
            name: p.name,
            createdAt: now - idx * 1000,
            lastOpenedAt: now - idx * 1000,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: p.files.length,
          });
          p.files.forEach((f) => {
            tx.objectStore('projectFiles').put({
              projectId: p.id,
              path: f.path,
              content: f.content,
              language: f.language || 'html',
              updatedAt: now - idx * 1000,
            });
          });
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  }, projects);
}

async function readIdbFile(page, projectId, filePath) {
  return page.evaluate(async ({ pid, fp }) => {
    return new Promise((resolve) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projectFiles', 'readonly');
        const get = tx.objectStore('projectFiles').get([pid, fp]);
        get.onsuccess = () => { db.close(); resolve(get.result?.content ?? null); };
        get.onerror = () => { db.close(); resolve(null); };
      };
      req.onerror = () => resolve(null);
    });
  }, { pid: projectId, fp: filePath });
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

async function getActiveMonacoText(page) {
  return page.evaluate(() => window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue() || '');
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    document.documentElement.setAttribute('data-theme', t);
    if (t === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
  }, theme);
  await page.waitForTimeout(120);
}

async function main() {
  const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-qa03a-fix-'));
  const cssImportPath = path.join(fixtureDir, 'css-import.json');
  const badImportPath = path.join(fixtureDir, 'bad-import.json');
  fs.writeFileSync(cssImportPath, JSON.stringify({
    name: 'Imported CSS Button',
    type: 'css',
    category: 'Imports',
    html: '',
    css: '.qa03a-btn { color: teal; }',
    javascript: '',
  }));
  fs.writeFileSync(badImportPath, '{broken json');

  const server = await startServer();
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  try {
    // -----------------------------------------------------------------------
    // Scenarios A-D
    // -----------------------------------------------------------------------
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await seedProjects(page, [
      { id: 'qa03a-a', name: 'Project Alpha 03A', files: [{ path: 'index.html', content: '<h1>Initial Alpha 03A</h1>', language: 'html' }] },
      { id: 'qa03a-b', name: 'Project Beta 03A', files: [{ path: 'index.html', content: '<h1>Initial Beta 03A</h1>', language: 'html' }] },
    ]);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('Project Alpha 03A').first().click();
    await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });

    // Scenario A: Accessibility, tabs, list/grid, focus trap, Escape, focus restore
    await openSnippetManagerViaPalette(page);
    const modal = page.getByTestId('snippet-manager-modal');
    const modalA11y = await modal.evaluate((el) => {
      const labelledBy = el.getAttribute('aria-labelledby');
      const titleEl = labelledBy ? document.getElementById(labelledBy) : null;
      const tablist = el.querySelector('[role="tablist"]');
      const tabs = Array.from(el.querySelectorAll('[role="tab"]'));
      const panel = el.querySelector('[role="tabpanel"]');
      return {
        role: el.getAttribute('role'),
        ariaModal: el.getAttribute('aria-modal'),
        titleText: titleEl?.textContent?.trim(),
        initialFocusLabel: document.activeElement?.getAttribute('aria-label'),
        hasTablist: Boolean(tablist),
        tabCount: tabs.length,
        tabSelected: tabs.map((t) => t.getAttribute('aria-selected')),
        tabIndex: tabs.map((t) => t.getAttribute('tabindex')),
        panelLabelledBy: panel?.getAttribute('aria-labelledby'),
        controlsMatch: tabs[0]?.getAttribute('aria-controls') === panel?.id,
      };
    });
    assert.equal(modalA11y.role, 'dialog');
    assert.equal(modalA11y.ariaModal, 'true');
    assert.equal(modalA11y.titleText, 'Snippet Manager');
    assert.equal(modalA11y.initialFocusLabel, 'Close Snippet Manager dialog');
    assert.equal(modalA11y.hasTablist, true);
    assert.equal(modalA11y.tabCount, 2);
    assert.deepEqual(modalA11y.tabSelected, ['true', 'false']);
    assert.deepEqual(modalA11y.tabIndex, ['0', '-1']);
    assert.equal(modalA11y.controlsMatch, true);

    // ArrowRight / ArrowLeft / End / Home tab keyboard navigation
    const listTab = modal.getByTestId('snippet-tab-list');
    const createTab = modal.getByTestId('snippet-tab-create');
    await listTab.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await createTab.getAttribute('aria-selected'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'snippet-tab-create');
    await page.keyboard.press('Home');
    assert.equal(await listTab.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('End');
    assert.equal(await createTab.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await listTab.getAttribute('aria-selected'), 'true');

    // List / Grid view toggle semantics
    const listBtn = modal.getByTestId('snippet-view-list');
    const gridBtn = modal.getByTestId('snippet-view-grid');
    assert.equal(await listBtn.getAttribute('aria-label'), 'List view');
    assert.equal(await listBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await gridBtn.getAttribute('aria-label'), 'Grid view');
    assert.equal(await gridBtn.getAttribute('aria-pressed'), 'false');
    await gridBtn.click();
    assert.equal(await gridBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await listBtn.getAttribute('aria-pressed'), 'false');
    await listBtn.click();

    // Focus trap: Shift+Tab from first focusable wraps inside modal
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="snippet-manager-modal"]')));
      assert.equal(inside, true, 'Tab escaped SnippetManagerModal focus trap');
    }
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="snippet-manager-modal"]'))),
      true,
      'Shift+Tab escaped SnippetManagerModal focus trap',
    );

    // Open VscSelect dropdown -> Escape closes dropdown ONLY -> Escape again closes modal & restores focus
    await modal.getByTestId('snippet-type-filter').click();
    await page.getByRole('listbox', { name: 'Filter snippets by type' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByRole('listbox', { name: 'Filter snippets by type' }).waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await modal.isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'snippet-type-filter');
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'detached', timeout: 5000 });
    const assertRestoredToMonaco = async (label) => {
      const check = () => page.evaluate(() => ({
        inPalette: Boolean(document.activeElement?.closest('[data-testid="command-palette-modal"]')),
        tag: document.activeElement?.tagName,
        inMonaco: Boolean(document.activeElement?.closest('.monaco-editor')),
      }));
      const polled = await pollUntil(async () => {
        const s = await check();
        return { ok: s.inMonaco && !s.inPalette && s.tag !== 'BODY', ...s };
      }, { timeoutMs: 2000, intervalMs: 25, label: `focus-restore-${label}` });
      await page.waitForTimeout(120);
      const stable = await check();
      assert.equal(stable.inPalette, false, `${label}: focus moved into unmounted Command Palette`);
      assert.notEqual(stable.tag, 'BODY', `${label}: focus dropped to BODY`);
      assert.equal(stable.inMonaco, true, `${label}: focus stolen away from Monaco (${JSON.stringify(stable)})`);
      return polled.lastResult;
    };
    const restoredViaEsc = await assertRestoredToMonaco('escape');
    // Verify close button also restores focus to Monaco without dropping to BODY
    await openSnippetManagerViaPalette(page);
    await modal.getByRole('button', { name: 'Close Snippet Manager dialog' }).click();
    await modal.waitFor({ state: 'detached', timeout: 5000 });
    const restoredViaClose = await assertRestoredToMonaco('close-button');
    console.log('PASS SCENARIO A: Modal a11y, tablist keyboard nav, list/grid aria-pressed, focus trap, Escape guard, focus restore verified', JSON.stringify({ esc: restoredViaEsc, close: restoredViaClose }));

    // Scenario B: Import, malformed reject, Copy, Edit, Replace Current File label + confirm/cancel + Ctrl+Z
    await openSnippetManagerViaPalette(page);
    const fileInput = modal.locator('input[type="file"][accept=".json"]');
    await fileInput.setInputFiles(cssImportPath);
    await modal.locator('[data-testid="snippet-card"][data-snippet-name="Imported CSS Button"]').waitFor({ timeout: 5000 });

    await fileInput.setInputFiles(badImportPath);
    await modal.getByRole('alert').waitFor({ timeout: 5000 });

    await modal.getByRole('button', { name: 'Copy Imported CSS Button' }).click();
    assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes('.qa03a-btn { color: teal; }'));

    await modal.getByRole('button', { name: 'More actions for Imported CSS Button' }).click();
    const menuReplaceText = await modal.getByRole('button', { name: 'Replace Current File' }).last().textContent();
    assert.equal(menuReplaceText?.trim(), 'Replace Current File');
    assert.equal(await modal.getByText('Replace All', { exact: true }).count(), 0, 'Legacy misleading "Replace All" label must not appear');
    await modal.getByRole('button', { name: 'Edit', exact: true }).click();
    await modal.locator('#snippet-code-css').fill('.qa03a-btn { color: navy; }');
    await modal.getByRole('button', { name: /Update Snippet/i }).click();
    await modal.locator('[data-testid="snippet-card"][data-snippet-name="Imported CSS Button"]').waitFor({ timeout: 5000 });
    const storedEdited = await page.evaluate(() => JSON.parse(localStorage.getItem('gb-coder-snippets') || '[]'));
    assert.ok(storedEdited[0].css.includes('color: navy'));

    // Create HTML snippet for Replace Current File + Quick Insert + Project Switch Race
    await modal.getByTestId('snippet-tab-create').click();
    await modal.getByPlaceholder('My Awesome Snippet').fill('Hero 03A');
    await modal.getByRole('button', { name: 'HTML', exact: true }).click();
    await modal.locator('#snippet-code-html').fill('<section>HERO_03A_MARKER</section>');
    await modal.getByRole('button', { name: /Save Snippet/i }).click();
    const heroCard = modal.locator('[data-testid="snippet-card"][data-snippet-name="Hero 03A"]');
    await heroCard.waitFor({ timeout: 5000 });

    // Cancel replacement preserves original text
    await heroCard.getByRole('button', { name: /Replace current file with Hero 03A/i }).click();
    const confirmDlg = page.getByTestId('snippet-replace-confirm-dialog');
    await confirmDlg.waitFor({ state: 'visible', timeout: 5000 });
    const dlgText = await confirmDlg.innerText();
    assert.ok(dlgText.includes('index.html'), 'Confirmation must identify target file');
    assert.ok(dlgText.includes('Project Alpha 03A'), 'Confirmation must identify project name');
    await page.screenshot({ path: path.join(OUT_DIR, 'qa-followup-03a-replace-confirm.png') });
    await page.getByTestId('snippet-replace-cancel').click();
    await confirmDlg.waitFor({ state: 'detached', timeout: 5000 });
    assert.ok((await getActiveMonacoText(page)).includes('Initial Alpha 03A'));

    // Confirm replacement + Ctrl+Z undo
    await openSnippetManagerViaPalette(page);
    await heroCard.getByRole('button', { name: /Replace current file with Hero 03A/i }).click();
    await confirmDlg.waitFor({ state: 'visible', timeout: 5000 });
    await page.getByTestId('snippet-replace-confirm').click();
    await page.waitForFunction(() => Boolean(window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue()?.includes('HERO_03A_MARKER')), undefined, { timeout: 5000 });
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('Control+Z');
    await page.waitForFunction(() => Boolean(window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue()?.includes('Initial Alpha 03A')), undefined, { timeout: 5000 });
    console.log('PASS SCENARIO B: Import CSS, reject bad JSON, Copy, Edit, Replace Current File confirm/cancel, and Ctrl+Z undo verified');

    // Scenario C: Quick Insert in Alpha + Project Switch Race cancels pending replace (Beta untouched)
    await openSnippetManagerViaPalette(page);
    await heroCard.getByRole('button', { name: /Quick Insert/i }).click();
    await page.waitForFunction(() => Boolean(window.monaco?.editor?.getEditors?.()?.[0]?.getModel()?.getValue()?.includes('HERO_03A_MARKER')), undefined, { timeout: 5000 });
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.press('Control+S');
    await pollUntil(async () => {
      const c = await readIdbFile(page, 'qa03a-a', 'index.html');
      return { ok: Boolean(c && c.includes('HERO_03A_MARKER')), c };
    }, { timeoutMs: 8000, label: 'alpha-saved-marker' });

    // Open replace confirm dialog in Alpha, then switch to Beta via Dashboard
    await openSnippetManagerViaPalette(page);
    await modal.getByTestId('snippet-tab-create').click();
    await modal.getByPlaceholder('My Awesome Snippet').fill('Race Overwrite');
    await modal.getByRole('button', { name: 'HTML', exact: true }).click();
    await modal.locator('#snippet-code-html').fill('<p>SHOULD_NOT_HIT_BETA</p>');
    await modal.getByRole('button', { name: /Save Snippet/i }).click();
    await modal.locator('[data-testid="snippet-card"][data-snippet-name="Race Overwrite"]').getByRole('button', { name: /Replace current file with Race Overwrite/i }).click();
    await confirmDlg.waitFor({ state: 'visible', timeout: 5000 });

    // Navigate directly to Project Beta while confirmation dialog is open
    await page.evaluate(() => {
      window.history.pushState({}, '', '/app/projects/qa03a-b/ide');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.waitForFunction(() => location.pathname.includes('qa03a-b'), undefined, { timeout: 5000 });
    await confirmDlg.waitFor({ state: 'detached', timeout: 5000 });
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
    const betaText = await getActiveMonacoText(page);
    assert.ok(betaText.includes('Initial Beta 03A'), `Expected Beta untouched, got: ${betaText}`);
    assert.equal(betaText.includes('SHOULD_NOT_HIT_BETA'), false);
    const betaIdb = await readIdbFile(page, 'qa03a-b', 'index.html');
    assert.ok(betaIdb && betaIdb.includes('Initial Beta 03A') && !betaIdb.includes('SHOULD_NOT_HIT_BETA'));
    const alphaIdb = await readIdbFile(page, 'qa03a-a', 'index.html');
    assert.ok(alphaIdb && alphaIdb.includes('HERO_03A_MARKER') && !alphaIdb.includes('SHOULD_NOT_HIT_BETA'));
    console.log('PASS SCENARIO C: Quick Insert, Project A/B isolation, and project-switch race cancellation verified');

    // Scenario D: Desktop & Mobile 390x844 Light/Dark themes + screenshots
    await openSnippetManagerViaPalette(page);
    for (const vp of [{ width: 1280, height: 800, tag: 'desktop' }, { width: 390, height: 844, tag: '390' }]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of ['light', 'dark']) {
        await setTheme(page, theme);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
        assert.equal(overflow, false, `Outer horizontal overflow at ${vp.tag} ${theme}`);
        await modal.getByTestId('snippet-type-filter').click();
        await page.getByRole('listbox', { name: 'Filter snippets by type' }).waitFor({ timeout: 5000 });
        await page.screenshot({ path: path.join(OUT_DIR, `qa-followup-03a-snippets-${vp.tag}-${theme}.png`) });
        await page.keyboard.press('Escape');
        assert.equal(await modal.isVisible(), true);
      }
    }
    console.log('PASS SCENARIO D: Desktop & mobile 390x844 light/dark themes, dropdown stacking, and zero overflow verified');
    await ctx.close();

    // -----------------------------------------------------------------------
    // Scenario E: Live Offline Preparation, Cold Offline Open, Create & Reload
    // -----------------------------------------------------------------------
    const offCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const offPage = await offCtx.newPage();
    offPage.on('pageerror', (e) => pageErrors.push(e.message));
    await offPage.goto(BASE_URL, { waitUntil: 'networkidle' });
    await pollUntil(async () => offPage.evaluate(async () => {
      const reg = await navigator.serviceWorker?.getRegistration('/app/');
      return Boolean(reg?.active);
    }), { timeoutMs: 20000, label: 'sw-active-offline-ctx' });
    await seedProjects(offPage, [
      { id: 'qa03a-off', name: 'Offline 03A Proj', files: [{ path: 'index.html', content: '<h1>Offline Safe 03A</h1>', language: 'html' }] },
    ]);
    await offPage.evaluate(() => {
      localStorage.setItem('gb-coder-snippets', JSON.stringify([{
        id: 'pre-03a',
        name: 'Pre Offline 03A',
        html: '<p>pre</p>',
        css: '',
        javascript: '',
        type: 'html',
        scope: 'private',
        category: 'Offline',
        createdAt: '2026-12-26T00:00:00.000Z',
        updatedAt: '2026-12-26T00:00:00.000Z',
      }]));
    });
    await offPage.reload({ waitUntil: 'networkidle' });
    await offPage.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), undefined, { timeout: 15000 });

    await offPage.evaluate(() => {
      window.dispatchEvent(new CustomEvent('gb-coder:open-storage-offline', { detail: { tab: 'offline' } }));
    });
    await offPage.getByTestId('storage-offline-modal').waitFor({ state: 'visible', timeout: 10000 });
    const lazyCb = offPage.getByTestId('prep-checkbox-lazy-editor-chunks');
    await lazyCb.waitFor({ state: 'visible', timeout: 15000 });
    if (!(await lazyCb.isChecked())) await lazyCb.check();
    await offPage.getByTestId('btn-prepare-offline').click();
    await offPage.getByText(/Preparation completed/i).first().waitFor({ timeout: 120000 });

    const manifest = JSON.parse(fs.readFileSync(path.join(DIST_DIR, 'offline-editor-manifest.json'), 'utf8'));
    const snipChunk = manifest.required.find((p) => /SnippetManagerModal/i.test(p));
    assert.ok(snipChunk, 'SnippetManagerModal must be listed in offline-editor-manifest.json');
    const cached = await offPage.evaluate(async (urlPath) => {
      const c = await caches.open('gbcoder-app-chunks-cache');
      const m = await c.match(new URL(urlPath, location.origin).href, { ignoreVary: true });
      return m ? { ok: true, status: m.status } : { ok: false };
    }, snipChunk);
    assert.equal(cached.ok, true, `${snipChunk} must be cached in gbcoder-app-chunks-cache`);

    await offCtx.setOffline(true);
    await offPage.goto(`${BASE_URL}projects/qa03a-off/ide`, { waitUntil: 'domcontentloaded' });
    await offPage.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await offPage.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });

    await openSnippetManagerViaPalette(offPage);
    await offPage.locator('[data-testid="snippet-card"][data-snippet-name="Pre Offline 03A"]').waitFor({ timeout: 5000 });
    const offModal = offPage.getByTestId('snippet-manager-modal');
    await offModal.getByTestId('snippet-tab-create').click();
    await offModal.getByPlaceholder('My Awesome Snippet').fill('Created Offline 03A');
    await offModal.getByRole('button', { name: 'CSS', exact: true }).click();
    await offModal.locator('#snippet-code-css').fill('.off03a { color: green; }');
    await offModal.getByRole('button', { name: /Save Snippet/i }).click();
    await offModal.locator('[data-testid="snippet-card"][data-snippet-name="Created Offline 03A"]').waitFor({ timeout: 5000 });

    await offPage.reload({ waitUntil: 'domcontentloaded' });
    await offPage.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await offPage.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
    await openSnippetManagerViaPalette(offPage);
    const offNames = await offPage.locator('[data-testid="snippet-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-snippet-name')).sort());
    assert.deepEqual(offNames, ['Created Offline 03A', 'Pre Offline 03A']);
    await offPage.keyboard.press('Escape');
    assert.ok((await getActiveMonacoText(offPage)).includes('Offline Safe 03A'));
    console.log(`PASS SCENARIO E: ${snipChunk} cached (HTTP ${cached.status}), cold-opened & created offline, persisted across offline reload, project file untouched`);
    await offCtx.close();

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log('\nALL QA-FOLLOWUP-03A UNIT & E2E VERIFICATION CHECKS PASSED.');
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nQA-FOLLOWUP-03A VERIFY FAILED:', err);
  process.exit(1);
});

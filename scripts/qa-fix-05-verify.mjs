/**
 * QA-FIX-05 Verification Suite (Mobile Responsive UI & Accessibility)
 *
 * Verifies against production dist/app build:
 *   A. Dashboard 390x844 (dark & light) + 320x568 zero header overlap / zero outer overflow.
 *   B. IDE 390x844 (dark & light) + 320x568 bottom-panel OUTPUT tab zero overlap / terminal fits.
 *   C. Full 9-viewport responsive matrix (320x568 .. 1920x1080) x 2 themes (light & dark).
 *   D. CodeHistoryPage dialogs: role="dialog", aria-modal, aria-labelledby, Escape, focus trap,
 *      focus restoration, close aria-label, VscSelect keyboard filters, GB-QA-006 notice intact.
 *   E. StorageAndOfflineModal tabs: role="tablist", role="tab", role="tabpanel", aria-selected,
 *      aria-controls, aria-labelledby, ArrowLeft/ArrowRight/Home/End keyboard switching.
 *   F. OutputPanel VscSelect portal dropdown renders unclipped inside bottom panel & selects via keyboard.
 *   G. Preserved QA-FIX-04 lazy loading (SnapshotManagerModal & FileTimelinePanel absent on IDE startup).
 *
 * Run with: node scripts/qa-fix-05-verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const OUT_DIR = path.resolve('docs/qa/evidence');
const PORT = 4197;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
fs.mkdirSync(OUT_DIR, { recursive: true });

const VIEWPORTS = [
  { width: 320, height: 568 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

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

async function seedProjectAndHistory(page) {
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
        tx.objectStore('projects').put({
          id: 'qa05-mobile',
          name: 'QA05 Mobile Responsive Test Project With Long Name',
          createdAt: now,
          lastOpenedAt: now,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 2,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa05-mobile',
          path: 'index.html',
          content: '<!doctype html><html><body><h1>QA05</h1></body></html>',
          language: 'html',
          updatedAt: now,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa05-mobile',
          path: 'style.css',
          content: 'body { margin: 0; font-family: sans-serif; }',
          language: 'css',
          updatedAt: now,
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    // Seed code history for Scenario C
    localStorage.setItem(
      'gb-coder-history',
      JSON.stringify([
        {
          id: 'hist-qa05-1',
          title: 'QA05 Sample Card Component',
          language: 'html',
          code_content: '<div class="card"><h2>Accessible Card</h2><p>Hello QA-FIX-05</p></div>',
          created_at: new Date().toISOString(),
        },
        {
          id: 'hist-qa05-2',
          title: 'QA05 Theme Styles',
          language: 'css',
          code_content: '.card { border: 1px solid #3c3c3c; padding: 16px; }',
          created_at: new Date(Date.now() - 60000).toISOString(),
        },
      ]),
    );
  });
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    localStorage.setItem('gbcoder-theme', t);
    localStorage.setItem('theme', t);
    document.documentElement.setAttribute('data-theme', t);
    if (t === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
  }, theme);
  await page.waitForTimeout(150);
}

async function runResponsiveMatrix(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await seedProjectAndHistory(page);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByTestId('dashboard-topbar').waitFor({ timeout: 15000 });

  const results = [];
  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(120);
      const d = await page.evaluate(() => {
        const brand = document.querySelector('[aria-label="GB Coder Dashboard Home"]')?.getBoundingClientRect();
        const newBtn = document.querySelector('[data-testid="shell-new-project"]')?.getBoundingClientRect();
        return {
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
          brandRight: brand?.right ?? 0,
          newBtnLeft: newBtn?.left ?? 0,
          overlap: brand && newBtn ? brand.right > newBtn.left + 1 : false,
        };
      });
      assert.ok(d.scrollW <= d.clientW + 1, `Dashboard overflow at ${vp.width}x${vp.height} (${theme}): ${d.scrollW} > ${d.clientW}`);
      assert.equal(d.overlap, false, `Dashboard brand overlaps New button at ${vp.width}x${vp.height} (${theme})`);
      if (vp.width === 390 || (vp.width === 320 && theme === 'dark')) {
        await page.screenshot({ path: path.join(OUT_DIR, `qa-fix-05-after-dashboard-${vp.width}-${theme}.png`) });
      }
      results.push({ surface: 'dashboard', vp: `${vp.width}x${vp.height}`, theme, overflow: d.scrollW > d.clientW + 1, overlap: d.overlap });
    }
  }

  // Track IDE startup JS chunks (QA-FIX-04 preservation check)
  const ideJs = [];
  page.on('response', (res) => {
    const url = res.url();
    if (url.includes('/app/assets/') && url.endsWith('.js')) {
      ideJs.push(url.split('/app/assets/')[1].split('?')[0]);
    }
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await setTheme(page, 'dark');
  await page.getByText('QA05 Mobile Responsive').first().click();
  await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
  await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);

  assert.ok(!ideJs.some((f) => /SnapshotManagerModal/i.test(f)), 'QA-FIX-04 regression: SnapshotManagerModal loaded eagerly');
  assert.ok(!ideJs.some((f) => /FileTimelinePanel/i.test(f)), 'QA-FIX-04 regression: FileTimelinePanel loaded eagerly');
  console.log('PASS QA-FIX-04 PRESERVED: SnapshotManagerModal & FileTimelinePanel absent on IDE startup');

  for (const theme of ['dark', 'light']) {
    await setTheme(page, theme);
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(160);
      const i = await page.evaluate(() => {
        const dock = document.querySelector('[data-testid="vscode-terminal-dock"]');
        const outTab = document.querySelector('[data-testid="bottom-tab-output"]');
        const newTerm = document.querySelector('[data-testid="terminal-new-btn"]');
        const maxBtn = document.querySelector('[data-testid="bottom-panel-maximize-btn"]');
        const closeBtn = document.querySelector('[data-testid="bottom-panel-close-btn"]');
        const actionLefts = [newTerm, maxBtn, closeBtn]
          .map((el) => el?.getBoundingClientRect())
          .filter((r) => r && r.width > 0 && r.height > 0)
          .map((r) => r.left);
        const actionsLeft = actionLefts.length ? Math.min(...actionLefts) : Infinity;
        const tablist = document.querySelector('[data-testid="vscode-terminal-dock"] [role="tablist"]');
        const tablistRect = tablist?.getBoundingClientRect();
        const outRect = outTab?.getBoundingClientRect();
        // Inside horizontal scroll tablist, tab must NOT overlap action buttons visually
        const visibleTabRight = tablistRect ? Math.min(outRect?.right ?? 0, tablistRect.right) : (outRect?.right ?? 0);
        return {
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
          dockPresent: Boolean(dock),
          outTabOverlapActions: visibleTabRight > actionsLeft + 1,
          tablistScrollable: tablist ? tablist.scrollWidth > tablist.clientWidth + 1 : false,
        };
      });
      assert.ok(i.scrollW <= i.clientW + 1, `IDE overflow at ${vp.width}x${vp.height} (${theme}): ${i.scrollW} > ${i.clientW}`);
      assert.equal(i.outTabOverlapActions, false, `IDE OUTPUT tab overlaps actions at ${vp.width}x${vp.height} (${theme})`);
      if (vp.width === 390 || (vp.width === 320 && theme === 'dark') || (vp.width === 1280 && theme === 'dark')) {
        await page.screenshot({ path: path.join(OUT_DIR, `qa-fix-05-after-ide-${vp.width}-${theme}.png`) });
      }
      results.push({ surface: 'ide', vp: `${vp.width}x${vp.height}`, theme, overflow: i.scrollW > i.clientW + 1, overlap: i.outTabOverlapActions, tablistScrollable: i.tablistScrollable });
    }
  }

  // Test Scenario E: Keyboard tab switching on bottom panel + OutputPanel VscSelect portal unclipped
  await page.setViewportSize({ width: 390, height: 844 });
  await setTheme(page, 'dark');
  const termTab = page.getByTestId('bottom-tab-terminal');
  await termTab.focus();
  await page.keyboard.press('ArrowRight'); // Problems
  await page.keyboard.press('ArrowRight'); // Output
  assert.equal(await page.getByTestId('bottom-tab-output').getAttribute('aria-selected'), 'true', 'ArrowRight failed to activate Output tab');
  await page.getByTestId('output-channel-select').waitFor({ timeout: 5000 });
  await page.getByTestId('output-channel-select').click();
  await page.getByRole('listbox', { name: 'Output channel' }).waitFor({ timeout: 5000 });
  await page.screenshot({ path: path.join(OUT_DIR, 'qa-fix-05-after-output-select.png') });
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const selectedChannel = await page.getByTestId('output-channel-select').innerText();
  assert.ok(/Server|System|Build|Runtime/i.test(selectedChannel), `Unexpected OutputPanel VscSelect value: ${selectedChannel}`);
  console.log(`PASS SCENARIO B & E: 18/18 responsive matrix checks + OutputPanel VscSelect (${selectedChannel.trim()})`);

  // Check native <select> count in live IDE DOM
  const ideNativeSelects = await page.locator('select').count();
  assert.equal(ideNativeSelects, 0, `Expected 0 native <select> in IDE, found ${ideNativeSelects}`);

  // Scenario D: Storage & Offline modal accessible tabs
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /Settings/i }).first().click();
  await page.getByRole('button', { name: /Check Offline Readiness|Offline Readiness/i }).first().click();
  const tablist = page.getByRole('tablist', { name: 'Storage and offline sections' });
  await tablist.waitFor({ timeout: 10000 });
  const storageTab = page.getByTestId('tab-storage-explorer');
  const offlineTab = page.getByTestId('tab-offline-readiness');
  assert.equal(await storageTab.getAttribute('role'), 'tab');
  assert.equal(await offlineTab.getAttribute('role'), 'tab');
  assert.equal(await offlineTab.getAttribute('aria-selected'), 'true');
  assert.equal(await offlineTab.getAttribute('aria-controls'), 'storage-offline-panel-offline');
  assert.equal(await page.getByTestId('offline-readiness-panel').getAttribute('role'), 'tabpanel');
  assert.equal(await page.getByTestId('offline-readiness-panel').getAttribute('aria-labelledby'), 'storage-offline-tab-offline');
  await page.screenshot({ path: path.join(OUT_DIR, 'qa-fix-05-after-storage-tabs.png') });

  await offlineTab.focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await storageTab.getAttribute('aria-selected'), 'true', 'ArrowLeft failed to switch to Storage Explorer tab');
  assert.equal(await page.getByTestId('storage-explorer-panel').getAttribute('role'), 'tabpanel');
  await page.keyboard.press('End');
  assert.equal(await offlineTab.getAttribute('aria-selected'), 'true', 'End key failed to switch to Offline Readiness tab');
  await page.keyboard.press('Home');
  assert.equal(await storageTab.getAttribute('aria-selected'), 'true', 'Home key failed to switch to Storage Explorer tab');
  console.log('PASS SCENARIO D: StorageAndOfflineModal tablist/tab/tabpanel/ARIA/arrow-key navigation verified');

  // Scenario C: CodeHistoryPage accessible dialogs & VscSelect
  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('voice-command', {
        detail: { action: 'open_modal', param: 'history', transcript: 'open history' },
      }),
    );
  });
  await page.getByRole('heading', { name: 'Code History' }).waitFor({ timeout: 15000 });
  const historyLangBtn = page.getByTestId('history-language-filter');
  await historyLangBtn.waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await page.locator('select').count(), 0, 'Expected 0 native <select> in CodeHistoryPage');

  await historyLangBtn.click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="history-language-filter"]')?.getAttribute('aria-expanded') === 'true',
    undefined,
    { timeout: 5000 },
  );
  const langListbox = page.getByRole('listbox', { name: 'Filter history by language' });
  await langListbox.waitFor({ state: 'visible', timeout: 5000 });
  const initialLangActive = await historyLangBtn.getAttribute('aria-activedescendant');
  await page.keyboard.press('ArrowDown'); // HTML
  await page.waitForFunction(
    (prev) => {
      const cur = document.querySelector('[data-testid="history-language-filter"]')?.getAttribute('aria-activedescendant');
      return Boolean(cur) && cur !== prev;
    },
    initialLangActive,
    { timeout: 5000 },
  );
  await page.keyboard.press('Enter');
  await langListbox.waitFor({ state: 'detached', timeout: 5000 });
  await historyLangBtn.getByText('HTML', { exact: true }).waitFor({ timeout: 5000 });

  const historySortBtn = page.getByTestId('history-sort-select');
  await historySortBtn.click();
  await page.waitForFunction(
    () => document.querySelector('[data-testid="history-sort-select"]')?.getAttribute('aria-expanded') === 'true',
    undefined,
    { timeout: 5000 },
  );
  const sortListbox = page.getByRole('listbox', { name: 'Sort saved code files' });
  await sortListbox.waitFor({ state: 'visible', timeout: 5000 });
  const initialSortActive = await historySortBtn.getAttribute('aria-activedescendant');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(
    (prev) => {
      const cur = document.querySelector('[data-testid="history-sort-select"]')?.getAttribute('aria-activedescendant');
      return Boolean(cur) && cur !== prev;
    },
    initialSortActive,
    { timeout: 5000 },
  );
  await page.keyboard.press('Enter');
  await sortListbox.waitFor({ state: 'detached', timeout: 5000 });
  await historySortBtn.getByText('Sort by Title', { exact: true }).waitFor({ timeout: 5000 });

  // Verify focus enters preview dialog, traps Tab, closes on Escape, and restores focus
  const previewBtn = page.getByTitle('View full content').first();
  await previewBtn.focus();
  await previewBtn.click();
  const dialog = page.getByTestId('code-history-preview-modal');
  await dialog.waitFor({ timeout: 5000 });
  assert.equal(await dialog.getAttribute('role'), 'dialog');
  assert.equal(await dialog.getAttribute('aria-modal'), 'true');
  assert.ok(await dialog.getAttribute('aria-labelledby'));
  assert.ok(await dialog.getAttribute('aria-describedby'));
  const closeBtn = dialog.getByRole('button', { name: 'Close code preview dialog' });
  assert.equal(await closeBtn.isVisible(), true, 'Missing accessible close label on preview dialog');
  const initialFocusInDialog = await page.evaluate(() =>
    Boolean(document.querySelector('[data-testid="code-history-preview-modal"]')?.contains(document.activeElement)),
  );
  assert.equal(initialFocusInDialog, true, 'Initial focus did not move inside preview dialog');
  // Shift+Tab from first focusable wraps to last inside dialog (focus trap)
  await page.keyboard.press('Shift+Tab');
  const trappedInDialog = await page.evaluate(() =>
    Boolean(document.querySelector('[data-testid="code-history-preview-modal"]')?.contains(document.activeElement)),
  );
  assert.equal(trappedInDialog, true, 'Focus escaped preview dialog on Shift+Tab');
  await page.screenshot({ path: path.join(OUT_DIR, 'qa-fix-05-after-code-history-dialog.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 5000 });

  const focusRestored = await page.evaluate(() =>
    Boolean(document.activeElement && /View full content/i.test(document.activeElement.getAttribute('title') || document.activeElement.getAttribute('aria-label') || '')),
  );
  assert.equal(focusRestored, true, 'Focus did not restore to invoking Preview button after Escape');

  // Verify GB-QA-006 real AI Operations empty state (updated for QA-FOLLOWUP-01)
  await page.getByRole('button', { name: /AI Operations/i }).click();
  await page.getByText(/No AI operations recorded yet\./i).waitFor({ timeout: 5000 });
  console.log('PASS SCENARIO C: CodeHistoryPage dialog ARIA/focus-trap/Escape/restore + 2x VscSelect + AI Operations empty state verified');

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
  console.log(`\nALL QA-FIX-05 CHECKS PASSED (${results.length} matrix rows, 0 pageerrors).`);
  await ctx.close();
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({ headless: true });
  try {
    await runResponsiveMatrix(browser);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('\nQA-FIX-05 VERIFY FAILED:', err);
  process.exit(1);
});

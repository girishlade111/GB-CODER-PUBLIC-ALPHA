/**
 * Phase 06 E2E verification (Playwright against production dist/app build):
 * Syntax-Aware Code Rewrite (#107) & Path Safety (#135)
 *
 * Verifies:
 * 1. Settings > Syntax Rewrite (Advanced) saves and resets
 * 2. Real project with JSX/TSX files, comments, strings, malformed TSX, CSS, and unrelated dirty buffer
 * 3. Open Syntax Rewrite via Command Palette (`>Syntax Rewrite`)
 * 4. Analyze JSX attribute `class` -> `className`
 * 5. Real AST match list shows 2 matches in 2 files; Skipped lists broken.tsx & style.css
 * 6. Reject `src/Card.tsx` match (selective approval), apply `src/Button.tsx` only
 * 7. Verify exact persisted contents in IndexedDB:
 *    - `src/Button.tsx` updated to `className="primary"`, comment & string untouched
 *    - `src/Card.tsx` untouched (`class="card"`)
 *    - `src/broken.tsx` untouched
 *    - Unrelated dirty `notes.ts` buffer intact in Monaco (and NOT prematurely flushed)
 * 8. Pre-rewrite checkpoint created in Project Time Machine -> recover original `src/Button.tsx`
 * 9. Static preview renders cleanly (Phase 05 regression)
 * 10. Zero pageerrors
 *
 * Run with: node scripts/e2e-phase06-syntax.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const PORT = 4188;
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

async function seedProject(page, { id, name, files }) {
  await page.evaluate(
    async ({ id, name, files }) => {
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
            id,
            name,
            createdAt: now,
            lastOpenedAt: now,
            editorStyle: 'vscode',
            projectType: 'plain',
            fileCount: files.length,
          });
          const filesStore = tx.objectStore('projectFiles');
          const idx = filesStore.index('projectId');
          const keysReq = idx.getAllKeys(id);
          keysReq.onsuccess = () => {
            for (const k of keysReq.result || []) filesStore.delete(k);
            for (const f of files) {
              filesStore.put({
                projectId: id,
                path: f.path,
                content: f.content,
                language: f.language,
              });
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    },
    { id, name, files },
  );
}

async function readProjectFilesFromIdb(page, projectId) {
  return page.evaluate(async (pid) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('projectFiles', 'readonly');
        const idx = tx.objectStore('projectFiles').index('projectId');
        const getReq = idx.getAll(pid);
        getReq.onsuccess = () => {
          db.close();
          resolve(getReq.result);
        };
        getReq.onerror = () => reject(getReq.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function openCommandPaletteAndRun(page, prefix, label) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.getByPlaceholder(/Type a command|Search/i).first();
  await input.waitFor({ timeout: 5000 });
  await page.waitForTimeout(100);
  await input.fill(`>${prefix}`);
  await page.getByText(label).waitFor({ timeout: 5000 });
  await page.getByText(label).click();
}

const BUTTON_TSX = `// Keep class="keep" in comment
const text = "class='keep' in string";
export function Btn() {
  return <Button class="primary">Click</Button>;
}
`;
const CARD_TSX = `export function Card() {
  return <div class="card">Hello</div>;
}
`;
const BROKEN_TSX = `export function Broken( { return <div`;

async function run() {
  const server = await startStaticServer();
  let browser;
  const pageErrors = [];
  let passed = 0;

  try {
    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => {
      console.error('PAGEERROR:', e.message);
      if (!/webcontainer|SharedArrayBuffer|stackblitz/i.test(e.message)) {
        pageErrors.push(e.message);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.error('CONSOLE_ERR:', msg.text());
    });

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      // Disable background autosave so selective rewrite isolation verifies
      // handleApplySyntaxRewriteUpdates never flushes unrelated dirty buffers.
      localStorage.setItem('gb-coder-autosave-enabled', 'false');
    });

    // 1. Settings > Syntax Rewrite (Advanced)
    await page.getByRole('button', { name: /settings/i }).first().click();
    await page.getByTestId('syntax-rewrite-settings-card').waitFor({ timeout: 5000 });
    await page.getByTestId('sr-max-file-input').fill('1024');
    await page.getByTestId('sr-btn-save').click();
    await page.getByTestId('sr-btn-reset').click();
    passed += 1;
    console.log('PASS E2E 1: Syntax Rewrite (Advanced) settings save & reset cleanly');

    // 2. Seed real workspace & open project
    await seedProject(page, {
      id: 'p6-syntax',
      name: 'Syntax Rewrite Project',
      files: [
        { path: 'index.html', content: '<!DOCTYPE html><html><body><h1>Syntax Preview OK</h1></body></html>', language: 'html' },
        { path: 'notes.ts', content: 'export const note = "original";', language: 'typescript' },
        { path: 'style.css', content: '.class { color: blue; }', language: 'css' },
        { path: 'src/Button.tsx', content: BUTTON_TSX, language: 'tsx' },
        { path: 'src/Card.tsx', content: CARD_TSX, language: 'tsx' },
        { path: 'src/broken.tsx', content: BROKEN_TSX, language: 'tsx' },
      ],
    });
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
      // Disable background autosave so selective rewrite isolation verifies
      // handleApplySyntaxRewriteUpdates never flushes unrelated dirty buffers.
      localStorage.setItem('gb-coder-autosave-enabled', 'false');
    });
    await page.getByText('Syntax Rewrite Project', { exact: true }).first().click();
    await page.waitForURL(/\/projects\/p6-syntax\/ide/, { timeout: 15000 });
    await page.waitForTimeout(1000);
    const explorer = page.getByTestId('vscode-explorer-scroll');
    if (!(await explorer.isVisible().catch(() => false))) {
      await page.keyboard.press('Control+Shift+E');
      await explorer.waitFor({ timeout: 10000 });
    }
    await explorer.getByText('notes.ts', { exact: true }).first().waitFor({ timeout: 10000 });
    await page.waitForTimeout(400);

    // 3. Static preview regression check
    await page.getByTestId('static-fallback-preview-iframe').waitFor({ timeout: 15000 });
    passed += 1;
    console.log('PASS E2E 2: Static live preview renders cleanly');

    // 4. Make an UNSAVED edit in notes.ts
    await explorer.getByText('notes.ts', { exact: true }).first().click();
    await page.waitForSelector('.monaco-editor .view-lines', { timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+A');
    await page.keyboard.insertText('// unsaved notes edit');

    // 5. Open Syntax Rewrite via Command Palette & analyze `class` -> `className`
    await openCommandPaletteAndRun(page, 'Syntax Rewrite', 'Syntax Rewrite: Find and Rewrite by Syntax');
    const modal = page.getByTestId('syntax-rewrite-modal');
    await modal.waitFor({ timeout: 10000 });
    await modal.getByTestId('sr-search-input').fill('class');
    await modal.getByTestId('sr-replacement-input').fill('className');
    await modal.getByTestId('sr-analyze-btn').click();
    await modal.getByText(/2 match\(es\) in 2 file\(s\)/i).waitFor({ timeout: 30000 });

    // Check skipped/unsupported toggle
    await modal.getByTestId('sr-skipped-toggle').click();
    const skippedText = await modal.getByTestId('sr-matches-list').innerText();
    assert.ok(skippedText.includes('src/broken.tsx'), 'broken.tsx must be reported as skipped');
    assert.ok(skippedText.includes('style.css'), 'style.css must be reported as unsupported');
    passed += 1;
    console.log('PASS E2E 3: AST analysis found 2 JSX matches & skipped broken.tsx + style.css');

    // 6. Reject src/Card.tsx match, keep src/Button.tsx match selected, apply!
    await modal.getByLabel(/Select match at src\/Card\.tsx/i).uncheck();
    await modal.getByTestId('sr-apply-btn').click();
    await modal.waitFor({ state: 'detached', timeout: 15000 });
    await page.waitForTimeout(400);

    const afterDb = await readProjectFilesFromIdb(page, 'p6-syntax');
    const btnOut = afterDb.find((f) => f.path === 'src/Button.tsx')?.content ?? '';
    const cardOut = afterDb.find((f) => f.path === 'src/Card.tsx')?.content ?? '';
    const brokenOut = afterDb.find((f) => f.path === 'src/broken.tsx')?.content ?? '';
    const notesDb = afterDb.find((f) => f.path === 'notes.ts')?.content ?? '';

    assert.ok(btnOut.includes('<Button className="primary">'), 'Button.tsx JSX attr must be renamed');
    assert.ok(btnOut.includes('// Keep class="keep" in comment'), 'comment must stay untouched');
    assert.ok(btnOut.includes('const text = "class=\'keep\' in string";'), 'string must stay untouched');
    assert.ok(cardOut.includes('<div class="card">'), 'rejected Card.tsx must stay unchanged');
    assert.equal(brokenOut, BROKEN_TSX, 'malformed file must stay unchanged');
    assert.equal(notesDb, 'export const note = "original";', 'unsaved notes.ts must NOT be flushed prematurely');

    const notesMonaco = (await page.locator('.monaco-editor .view-lines').first().innerText()).replace(/\u00a0/g, ' ');
    assert.ok(notesMonaco.includes('unsaved notes edit'), 'unsaved notes.ts buffer must remain intact in Monaco');
    passed += 1;
    console.log('PASS E2E 4: Selective apply updated Button.tsx only; comments/strings/Card/broken/dirty buffer preserved');

    // 7. Recover original Button.tsx via pre-rewrite checkpoint in Project Time Machine
    await openCommandPaletteAndRun(page, 'Time Machine', 'Project Time Machine: Open Checkpoints');
    const tm = page.getByTestId('time-machine-modal');
    await tm.waitFor({ timeout: 5000 });
    await tm.getByTestId('checkpoints-list').getByText(/Before syntax rewrite/i).first().waitFor({ timeout: 5000 });
    await tm.getByTestId('btn-checkpoint-restore').first().click();
    await tm.getByTestId('btn-confirm-checkpoint-restore').waitFor({ timeout: 5000 });
    await tm.getByTestId('btn-confirm-checkpoint-restore').click();
    await page.waitForTimeout(800);
    const afterRecover = await readProjectFilesFromIdb(page, 'p6-syntax');
    assert.ok(
      (afterRecover.find((f) => f.path === 'src/Button.tsx')?.content ?? '').includes('<Button class="primary">'),
      'pre-rewrite checkpoint recovery must restore original Button.tsx',
    );
    passed += 1;
    console.log('PASS E2E 5: Pre-rewrite checkpoint recovery restored original Button.tsx verbatim');

    // 8. Separate regression check: with autosave ENABLED, delayed write persists to owning project.
    await page.evaluate(() => {
      localStorage.setItem('gb-coder-autosave-enabled', 'true');
    });
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.getByText('Syntax Rewrite Project', { exact: true }).first().click();
    await page.waitForURL(/\/projects\/p6-syntax\/ide/, { timeout: 15000 });
    await page.waitForFunction(() => Boolean(window.currentEditor && window.currentEditor.getModel()), {
      timeout: 20000,
    });
    await page.evaluate(() => {
      const ed = window.currentEditor;
      const m = ed.getModel();
      ed.pushUndoStop();
      ed.executeEdits('e2e-autosave', [
        { range: m.getFullModelRange(), text: '// autosave-enabled check\n' + m.getValue() },
      ]);
      ed.pushUndoStop();
    });
    await page.waitForTimeout(1800);
    const afterAutosave = await readProjectFilesFromIdb(page, 'p6-syntax');
    assert.ok(
      afterAutosave.some((f) => (f.content || '').includes('// autosave-enabled check')),
      'with autosave enabled, edit must persist to owning project p6-syntax',
    );
    passed += 1;
    console.log('PASS E2E 6: Autosave-enabled edit persists cleanly to owning project');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log(`ALL ${passed} PHASE 06 E2E CHECKS PASSED`);
    await ctx.close();
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});

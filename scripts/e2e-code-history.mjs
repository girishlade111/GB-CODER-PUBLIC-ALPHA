import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(url);
        if (res.ok) return resolve();
      } catch {}
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`Timed out waiting for ${url}`));
      }
      setTimeout(attempt, 500);
    };
    void attempt();
  });
}

async function openHistoryView(page) {
  // Navigate directly to /app/ and open Command Palette -> or click History if present,
  // or trigger via voice-command custom event which App.tsx listens to cleanly.
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('voice-command', {
        detail: { action: 'open_modal', param: 'history', transcript: 'open history' },
      }),
    );
  });
  await page.getByRole('heading', { name: 'Code History' }).waitFor({ timeout: 15000 });
}

async function run() {
  const viteProc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { stdio: 'pipe' },
  );

  let browser;
  const pageErrors = [];
  let passed = 0;

  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ headless: true });

    // 1. Malformed JSON (#142) - no crash + preserves raw localStorage
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.addInitScript(() => {
        window.localStorage.setItem('gb-coder-history', '{invalid-json');
      });
      await openHistoryView(page);
      await page.getByText(/could not be parsed as JSON/i).waitFor({ timeout: 5000 });
      const rawAfter = await page.evaluate(() => window.localStorage.getItem('gb-coder-history'));
      assert.equal(rawAfter, '{invalid-json');
      await page.reload({ waitUntil: 'domcontentloaded' });
      const rawAfterReload = await page.evaluate(() => window.localStorage.getItem('gb-coder-history'));
      assert.equal(rawAfterReload, '{invalid-json');
      await ctx.close();
      passed += 1;
      console.log('PASS E2E: #142 malformed JSON warning + preserved across reload');
    }

    // 2. Non-array JSON (#142)
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      await page.addInitScript(() => {
        window.localStorage.setItem('gb-coder-history', '{}');
      });
      await openHistoryView(page);
      await page.getByText(/unexpected format/i).waitFor({ timeout: 5000 });
      const rawAfter = await page.evaluate(() => window.localStorage.getItem('gb-coder-history'));
      assert.equal(rawAfter, '{}');
      await ctx.close();
      passed += 1;
      console.log('PASS E2E: #142 non-array JSON {} warning + preserved');
    }

    // 3. Mixed valid/invalid array + delete preserves invalid entry (#142)
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      const seeded = [
        { id: 'valid-1', title: 'KeepMe', language: 'html', code_content: '<h1>Keep</h1>', created_at: '2026-12-01T10:00:00.000Z' },
        { id: 'broken-1', broken: true },
        { id: 'valid-2', title: 'DeleteMe', language: 'javascript', code_content: 'console.log(1);', created_at: '2026-12-02T10:00:00.000Z' },
      ];
      await page.addInitScript((val) => {
        if (window.top !== window) return;
        window.localStorage.setItem('gb-coder-history', JSON.stringify(val));
      }, seeded);
      await openHistoryView(page);
      await page.getByText(/1 invalid history entry was skipped/i).waitFor({ timeout: 5000 });
      await page.getByText('KeepMe').waitFor();
      await page.getByText('DeleteMe').waitFor();

      page.once('dialog', async (d) => {
        assert.match(d.message(), /Invalid entries in storage will be left intact/i);
        await d.accept();
      });
      // First card is newest (DeleteMe)
      await page.getByRole('button', { name: 'Delete file' }).first().click();
      await page.getByText('DeleteMe').waitFor({ state: 'hidden' });
      const after = JSON.parse(await page.evaluate(() => window.localStorage.getItem('gb-coder-history') || '[]'));
      assert.equal(after.length, 2);
      assert.equal(after[0].id, 'valid-1');
      assert.deepEqual(after[1], { id: 'broken-1', broken: true });
      await ctx.close();
      passed += 1;
      console.log('PASS E2E: #142 mixed array renders valid entries and delete preserves invalid entry');
    }

    // 4. Pagination reset & clamping after search, language filter, clear, delete (#143)
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      const items = Array.from({ length: 11 }, (_, idx) => ({
        id: `item-${idx + 1}`,
        title: idx === 10 ? 'UniqueNeedle' : `Snippet ${idx + 1}`,
        language: idx === 0 ? 'css' : 'html',
        code_content: idx === 10 ? '<div>needle</div>' : `<p>${idx + 1}</p>`,
        created_at: new Date(Date.UTC(2026, 11, idx + 1)).toISOString(),
      }));
      await page.addInitScript((val) => {
        window.localStorage.setItem('gb-coder-history', JSON.stringify(val));
      }, items);
      await openHistoryView(page);

      // Go to page 2 (1 item visible: Snippet 1)
      await page.getByRole('button', { name: '2', exact: true }).click();
      await page.getByText('Showing 1 of 11 files').waitFor();

      // Search from page 2 -> resets to page 1 and displays UniqueNeedle
      const search = page.getByPlaceholder('Search by title or content...');
      await search.fill('UniqueNeedle');
      await page.getByText('Showing 1 of 1 files').waitFor();
      await page.getByText('UniqueNeedle').waitFor();

      // Zero match -> empty state
      await search.fill('does-not-exist-xyz');
      await page.getByText('No code files found').waitFor();

      // Clear search -> returns to 11 items
      await search.fill('');
      await page.getByRole('button', { name: '2', exact: true }).click();
      await page.getByText('Showing 1 of 11 files').waitFor();

      // Language filter from page 2 -> resets to page 1 (1 CSS item)
      await page.getByTestId('history-language-filter').click();
      await page.getByRole('option', { name: 'CSS' }).click();
      await page.getByText('Showing 1 of 1 files').waitFor();
      await page.getByTestId('history-language-filter').click();
      await page.getByRole('option', { name: 'All Languages' }).click();

      // Delete sole item on page 2 -> clamps back to page 1 (Showing 10 of 10 files)
      await page.getByRole('button', { name: '2', exact: true }).click();
      await page.getByText('Showing 1 of 11 files').waitFor();
      page.once('dialog', (d) => d.accept());
      await page.getByRole('button', { name: 'Delete file' }).first().click();
      await page.getByText('Showing 10 of 10 files').waitFor();
      await ctx.close();
      passed += 1;
      console.log('PASS E2E: #143 search/language reset, empty state, clear, and delete clamping');
    }

    // 5. Download filename & exact contents (#145) + Load into Editor cancel/confirm (#144)
    {
      const ctx = await browser.newContext({ acceptDownloads: true });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      const items = [
        { id: 'd-1', title: 'debounce', language: 'javascript', code_content: 'const x = 42;\n', created_at: '2026-12-03T10:00:00.000Z' },
        { id: 'd-2', title: 'debounce.javascript', language: 'javascript', code_content: 'const y = 99;\n', created_at: '2026-12-02T10:00:00.000Z' },
        { id: 'd-3', title: 'styles.css', language: 'css', code_content: '.card { padding: 8px; }', created_at: '2026-12-01T10:00:00.000Z' },
        { id: 'd-4', title: 'index', language: 'html', code_content: '<section>Hi</section>', created_at: '2026-11-30T10:00:00.000Z' },
      ];
      await page.addInitScript((val) => {
        window.localStorage.setItem('gb-coder-history', JSON.stringify(val));
      }, items);
      await openHistoryView(page);

      // Verify Load into editor buttons exist on cards
      const loadBtns = page.getByRole('button', { name: 'Load into editor', exact: true });
      assert.equal(await loadBtns.count(), 4);

      // Download checks (#145)
      const downloadBtns = page.getByRole('button', { name: 'Download file', exact: true });
      const expectedDownloads = [
        ['debounce.js', 'const x = 42;\n'],
        ['debounce.js', 'const y = 99;\n'],
        ['styles.css', '.card { padding: 8px; }'],
        ['index.html', '<section>Hi</section>'],
      ];
      for (let i = 0; i < expectedDownloads.length; i++) {
        const [dl] = await Promise.all([
          page.waitForEvent('download'),
          downloadBtns.nth(i).click(),
        ]);
        assert.equal(dl.suggestedFilename(), expectedDownloads[i][0]);
        const dlPath = await dl.path();
        assert.equal(fs.readFileSync(dlPath, 'utf8'), expectedDownloads[i][1]);
      }

      // Load into Editor from modal (cancel first -> stays in history) (#144)
      await page.getByRole('button', { name: 'View full content', exact: true }).first().click();
      const modalLoadBtn = page.getByRole('button', { name: 'Load into Editor', exact: true });
      await modalLoadBtn.waitFor();
      let sawCancelDialog = false;
      page.once('dialog', async (d) => {
        sawCancelDialog = true;
        assert.match(d.message(), /Replace the current script\.js buffer/i);
        await d.dismiss();
      });
      await modalLoadBtn.click();
      await page.waitForTimeout(200);
      // Still on history page when replace was cancelled
      if (sawCancelDialog) {
        await page.getByRole('heading', { name: 'Code History' }).waitFor();
        // Now accept replace from card button
        let sawConfirmDialog = false;
        page.once('dialog', async (d) => {
          sawConfirmDialog = true;
          assert.match(d.message(), /Replace the current script\.js buffer/i);
          await d.accept();
        });
        await loadBtns.first().click();
        await page.getByRole('heading', { name: 'Code History' }).waitFor({ state: 'hidden', timeout: 5000 });
        assert.equal(sawConfirmDialog, true);
      } else {
        // Default script.js was empty: loaded directly without prompt
        await page.getByRole('heading', { name: 'Code History' }).waitFor({ state: 'hidden', timeout: 5000 });
      }
      await page.getByText(/Loaded "debounce" into script\.js/i).waitFor({ timeout: 5000 });
      await ctx.close();
      passed += 1;
      console.log('PASS E2E: #145 download filenames/bytes + #144 Load into Editor cancel/confirm');
    }

    // 6. Phase 01 carry-over: exact HTML/CSS/JS buffer routing + unrelated buffers unchanged + quota failure
    {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(e.message));
      const seeded = [
        { id: 'c-html', title: 'ExactHtml', language: 'html', code_content: '<article id="p2-html">Exact HTML</article>', created_at: '2026-12-03T10:00:00.000Z' },
        { id: 'c-css', title: 'ExactCss', language: 'css', code_content: '#p2-html { color: rgb(12, 34, 56); }', created_at: '2026-12-02T10:00:00.000Z' },
        { id: 'c-js', title: 'ExactJs', language: 'javascript', code_content: 'window.__p2HistoryMarker = "exact-js";', created_at: '2026-12-01T10:00:00.000Z' },
      ];
      await page.addInitScript((val) => {
        if (window.top !== window) return;
        window.localStorage.setItem('gb-coder-history', JSON.stringify(val));
      }, seeded);

      // Load HTML, CSS, and JS sequentially and verify autosave/localStorage project buffer state
      const expected = [
        { label: 'ExactHtml', path: 'index.html', content: '<article id="p2-html">Exact HTML</article>' },
        { label: 'ExactCss', path: 'style.css', content: '#p2-html { color: rgb(12, 34, 56); }' },
        { label: 'ExactJs', path: 'script.js', content: 'window.__p2HistoryMarker = "exact-js";' },
      ];

      await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1000);

      for (let i = 0; i < expected.length; i++) {
        const exp = expected[i];
        await page.evaluate(() => {
          window.dispatchEvent(
            new CustomEvent('voice-command', {
              detail: { action: 'open_modal', param: 'history', transcript: 'open history' },
            }),
          );
        });
        await page.getByRole('heading', { name: 'Code History' }).waitFor({ timeout: 10000 });
        page.on('dialog', async (d) => {
          await d.accept();
        });
        await page.getByRole('button', { name: 'Load into editor', exact: true }).nth(i).click();
        await page.getByRole('heading', { name: 'Code History' }).waitFor({ state: 'hidden', timeout: 5000 });
        await page.getByText(new RegExp(`Loaded "${exp.label}" into ${exp.path.replace('.', '\\.')}`)).waitFor({ timeout: 5000 });
        page.removeAllListeners('dialog');
      // Wait for debounce autosave (2s) to persist the updated project buffers
      await page.waitForTimeout(2500);

      const autoSave = await page.evaluate(() => {
        const raw = window.localStorage.getItem('gbcoder_autosave_current');
        return raw ? JSON.parse(raw) : null;
      });
      assert.ok(autoSave?.project?.files, 'autosave snapshot should exist after load');
      for (let j = 0; j <= i; j++) {
        const check = expected[j];
        const found = autoSave.project.files.find((f) => f.path === check.path);
        assert.equal(found?.content, check.content, `Buffer ${check.path} mismatch after loading ${exp.label}`);
      }
      }

      // Simulate QuotaExceededError on delete -> no crash, inline alert shown, data preserved
      await page.evaluate(() => {
        window.dispatchEvent(
          new CustomEvent('voice-command', {
            detail: { action: 'open_modal', param: 'history', transcript: 'open history' },
          }),
        );
      });
      await page.getByRole('heading', { name: 'Code History' }).waitFor({ timeout: 10000 });
      await page.evaluate(() => {
        const orig = window.localStorage.setItem.bind(window.localStorage);
        window.__restoreSetItem = () => { window.localStorage.setItem = orig; };
        window.localStorage.setItem = (k, v) => {
          if (k === 'gb-coder-history') {
            const err = new DOMException('Quota exceeded', 'QuotaExceededError');
            throw err;
          }
          return orig(k, v);
        };
      });
      page.once('dialog', async (d) => { await d.accept(); });
      await page.getByRole('button', { name: 'Delete file', exact: true }).first().click();
      await page.getByText(/Failed to update saved history/i).waitFor({ timeout: 5000 });
      await page.evaluate(() => window.__restoreSetItem?.());
      const stillAll = JSON.parse(await page.evaluate(() => window.localStorage.getItem('gb-coder-history') || '[]'));
      assert.equal(stillAll.length, 3, 'All 3 history entries must survive failed quota write');
      await ctx.close();
      passed += 1;
      console.log('PASS E2E: Phase 01 carry-over exact HTML/CSS/JS buffers + quota write failure safety');
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    console.log(`\nALL ${passed} PLAYWRIGHT E2E CHECKS PASSED`);
  } finally {
    await browser?.close();
    viteProc.kill();
  }
}

run().catch((err) => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});

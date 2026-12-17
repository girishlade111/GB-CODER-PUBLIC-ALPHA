import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4210;
const BASE_URL = `http://localhost:${PORT}`;
const starterIds = process.argv.slice(2);
if (starterIds.length === 0) {
  console.error('Usage: node scratch/verify-webcontainer-starters-batch.mjs <id1> <id2> ...');
  process.exit(1);
}

function startPreviewServer() {
  return spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
}

function stopServer(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {}
}

async function waitForServer(url, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() < start < timeoutMs || Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${url}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Preview server timeout at ${url}`);
}

const serverProc = startPreviewServer();
const results = [];

try {
  await waitForServer(BASE_URL);
  console.log(`Preview server ready on ${BASE_URL}`);

  for (const id of starterIds) {
    const userDir = mkdtempSync(join(tmpdir(), `gb-wc-${id}-`));
    let ctx;
    const t0 = Date.now();
    try {
      ctx = await chromium.launchPersistentContext(userDir, {
        headless: true,
        channel: 'chromium',
        viewport: { width: 1280, height: 800 },
        args: [
          '--enable-features=SharedArrayBuffer,ThirdPartyStoragePartitioning',
          '--no-sandbox',
          '--disable-dev-shm-usage',
        ],
      });
      const page = ctx.pages()[0] || (await ctx.newPage());
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await page.goto(`${BASE_URL}/app/projects`, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.getByTestId('dashboard-new-project').waitFor({ state: 'visible', timeout: 25000 });
      await page.getByTestId('dashboard-new-project').click();

      await page.getByTestId('new-project-name').fill(`Verify ${id}`);
      const search = page.getByTestId('new-project-starter-search');
      await search.fill(id);

      const card = page.getByTestId(`new-project-template-${id}`);
      await card.waitFor({ state: 'visible', timeout: 10000 });
      await card.click();
      await page.getByTestId('new-project-create').click();

      await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 60000 });
      await page.locator('[data-testid="vscode-mode"]').waitFor({ state: 'visible', timeout: 30000 });

      await page.waitForFunction(
        () => Boolean(document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src')),
        undefined,
        { timeout: 180000, polling: 1000 },
      );
      const iframeSrc = await page.evaluate(
        () => document.querySelector('iframe[src*="webcontainer"], iframe[src*="local-corp"]')?.getAttribute('src') || '',
      );

      // Wait briefly for preview body to populate
      const frame = page.frameLocator('iframe[src*="webcontainer"], iframe[src*="local-corp"]').first();
      await frame.locator('body').waitFor({ state: 'visible', timeout: 45000 });
      let bodyText = '';
      const end = Date.now() + 30000;
      while (Date.now() < end) {
        bodyText = (await frame.locator('body').innerText().catch(() => '')).trim();
        if (bodyText.length > 0) break;
        await page.waitForTimeout(500);
      }

      const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
      const rec = {
        id,
        status: bodyText.length > 0 && pageErrors.length === 0 ? 'PASS' : 'FAIL',
        elapsedSec,
        iframeSrc,
        bodySample: bodyText.replace(/\s+/g, ' ').slice(0, 120),
        pageErrors,
      };
      console.log(JSON.stringify(rec));
      results.push(rec);
    } catch (err) {
      const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
      let xtermTail = '';
      try {
        const p = ctx?.pages()?.[0];
        if (p) {
          xtermTail = await p.evaluate(() => (document.querySelector('.xterm-rows')?.innerText || '').trim().slice(-600));
        }
      } catch {}
      const rec = { id, status: 'FAIL', elapsedSec, error: err.message, xtermTail };
      console.log(JSON.stringify(rec));
      results.push(rec);
    } finally {
      if (ctx) await ctx.close().catch(() => {});
      try { rmSync(userDir, { recursive: true, force: true }); } catch {}
    }
  }
} finally {
  stopServer(serverProc);
}

const failed = results.filter((r) => r.status !== 'PASS');
console.log(`BATCH SUMMARY: ${results.length - failed.length}/${results.length} PASSED`);
if (failed.length > 0) process.exit(1);

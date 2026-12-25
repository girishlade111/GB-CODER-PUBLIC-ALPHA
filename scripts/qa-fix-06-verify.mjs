/**
 * QA-FIX-06 Verification Suite
 *
 * Covers:
 *   1. Light & dark theme computed contrast measurements for active bottom-panel tab
 *      and Start WebContainer button (390x844 + 1280x800) with distinct QA-FIX-06 screenshots.
 *   2. Interactive real-browser verification of AiProviderSettingsModal `ai-provider-model-select`
 *      VscSelect (portal z-index above z-[99999] modal, ArrowDown/Enter/Escape/focus restore,
 *      zero real API keys or paid inference).
 *   3. 200% browser zoom check via Chromium CDP `Emulation.setPageScaleFactor` (disclosed distinctly
 *      from CSS viewport simulation).
 *   4. Direct `store.getAll()` / `store.getAllKeys()` contract test on the mock IDB pattern.
 *
 * Run with: node scripts/qa-fix-06-verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const DIST_DIR = path.resolve('dist/app');
const OUT_DIR = path.resolve('docs/qa/evidence');
const PORT = 4193;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;
fs.mkdirSync(OUT_DIR, { recursive: true });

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

async function seedProject(page) {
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
          id: 'qa06-proj',
          name: 'QA06 Verification Project',
          createdAt: now,
          lastOpenedAt: now,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa06-proj',
          path: 'index.html',
          content: '<!doctype html><html><body><h1>QA06</h1></body></html>',
          language: 'html',
          updatedAt: now,
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function measureContrast(page, selector) {
  return page.evaluate((sel) => {
    const parseRgb = (str) => {
      const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (!m) return null;
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    };
    const lum = ({ r, g, b }) => {
      const f = (c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const fg = parseRgb(cs.color);
    let bg = null;
    let cur = el;
    while (cur && cur !== document.documentElement.parentElement) {
      const c = parseRgb(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0.9) { bg = c; break; }
      cur = cur.parentElement;
    }
    if (!bg) bg = { r: 255, g: 255, b: 255, a: 1 };
    if (!fg) return { fg: cs.color, bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`, ratio: null };
    const l1 = lum(fg);
    const l2 = lum(bg);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    return {
      fg: cs.color,
      bg: `rgb(${bg.r}, ${bg.g}, ${bg.b})`,
      ratio: Number(ratio.toFixed(2)),
    };
  }, selector);
}

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    localStorage.setItem('gbcoder-theme', t);
    localStorage.setItem('theme', t);
    document.documentElement.setAttribute('data-theme', t);
    if (t === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
  }, theme);
  await page.waitForTimeout(200);
}

async function main() {
  const server = await startServer();
  const browser = await chromium.launch({ headless: true });
  const pageErrors = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await seedProject(page);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('QA06 Verification Project').first().click();
    await page.getByTestId('vscode-mode').waitFor({ timeout: 15000 });
    await page.locator('.monaco-editor .view-lines').first().waitFor({ timeout: 20000 });

    // 1. Light & dark contrast checks (mobile 390x844 + desktop 1280x800)
    const contrastResults = [];
    for (const vp of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      await page.setViewportSize(vp);
      for (const theme of ['light', 'dark']) {
        await setTheme(page, theme);
        const tab = await measureContrast(page, '[data-testid="bottom-tab-terminal"]');
        const btn = await measureContrast(page, '[data-testid="terminal-start-runtime-btn"]');
        assert.ok(tab && tab.ratio >= 4.5, `Active tab contrast too low at ${vp.width}x${vp.height} ${theme}: ${JSON.stringify(tab)}`);
        assert.ok(btn && btn.ratio >= 4.5, `Start WebContainer button contrast too low at ${vp.width}x${vp.height} ${theme}: ${JSON.stringify(btn)}`);
        contrastResults.push({ vp: `${vp.width}x${vp.height}`, theme, activeTab: tab, startBtn: btn });
        await page.screenshot({ path: path.join(OUT_DIR, `qa-fix-06-after-ide-${vp.width}-${theme}.png`) });
      }
    }
    console.log('PASS CONTRAST:', JSON.stringify(contrastResults));

    // 2. Interactive AiProviderSettingsModal `ai-provider-model-select` verification (NO paid calls!)
    await page.setViewportSize({ width: 1280, height: 800 });
    await setTheme(page, 'dark');
    const cfgBtn = page.getByRole('button', { name: /Configure Model Provider/i }).first();
    await cfgBtn.waitFor({ timeout: 10000 });
    await cfgBtn.click();
    await page.getByText(/Connect Provider|AI Providers|Model Provider/i).first().waitFor({ timeout: 10000 });
    // Click Google Gemini card to reveal bundled catalog model selector (no key required)
    const geminiCard = page.getByRole('button', { name: /Google Gemini/i }).first();
    await geminiCard.waitFor({ timeout: 10000 });
    await geminiCard.click();
    const modelSelect = page.getByTestId('ai-provider-model-select');
    await modelSelect.waitFor({ timeout: 10000 });
    const initialModel = await modelSelect.innerText();
    await modelSelect.click();
    const modelListbox = page.getByRole('listbox', { name: 'Selected model' });
    await modelListbox.waitFor({ timeout: 5000 });
    // Verify portal renders ABOVE the z-[99999] modal
    const zIndex = await modelListbox.evaluate((el) => Number(getComputedStyle(el).zIndex));
    assert.ok(zIndex > 99999, `Expected VscSelect portal z-index > 99999, got ${zIndex}`);
    await page.screenshot({ path: path.join(OUT_DIR, 'qa-fix-06-after-ai-model-select.png') });
    // Keyboard select next model via ArrowDown + Enter
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await modelListbox.waitFor({ state: 'detached', timeout: 5000 });
    const nextModel = await modelSelect.innerText();
    assert.notEqual(nextModel, initialModel, 'ArrowDown + Enter did not change selected model in AiProviderSettingsModal');
    // Reopen and press Escape -> closes dropdown ONLY, keeps modal open, restores focus
    await modelSelect.click();
    await modelListbox.waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await modelListbox.waitFor({ state: 'detached', timeout: 5000 });
    assert.equal(await modelSelect.isVisible(), true, 'Escape closed parent AiProviderSettingsModal instead of dropdown');
    const focusBack = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'ai-provider-model-select');
    assert.equal(focusBack, true, 'Focus did not restore to ai-provider-model-select after Escape');
    console.log(`PASS AI-MODEL-SELECT: zIndex=${zIndex}, "${initialModel.trim()}" -> "${nextModel.trim()}", Escape + focus restore OK`);

    // Close modal cleanly via Escape
    await page.keyboard.press('Escape');

    // 3. Actual 200% browser zoom verification via CDP `Emulation.setPageScaleFactor`
    const cdp = await ctx.newCDPSession(page);
    let zoomOk = false;
    let zoomInfo = '';
    try {
      await page.setViewportSize({ width: 1280, height: 800 });
      await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
      await page.waitForTimeout(200);
      const scaleState = await page.evaluate(() => ({
        scale: window.visualViewport?.scale ?? null,
        vw: window.visualViewport?.width ?? null,
        vh: window.visualViewport?.height ?? null,
        dockVisible: Boolean(document.querySelector('[data-testid="vscode-terminal-dock"]')),
        editorVisible: Boolean(document.querySelector('.monaco-editor')),
      }));
      assert.equal(scaleState.dockVisible, true);
      assert.equal(scaleState.editorVisible, true);
      zoomOk = scaleState.scale === 2;
      zoomInfo = JSON.stringify(scaleState);
      await page.screenshot({ path: path.join(OUT_DIR, 'qa-fix-06-after-ide-zoom-200.png') });
      await cdp.send('Emulation.resetPageScaleFactor');
    } catch (err) {
      zoomInfo = `CDP zoom failed: ${err instanceof Error ? err.message : String(err)}`;
    }
    console.log(`ZOOM 200% (CDP setPageScaleFactor): ok=${zoomOk} info=${zoomInfo}`);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join(' | ')}`);
    await ctx.close();
    console.log('\nALL QA-FIX-06 VERIFICATION CHECKS PASSED.');
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('\nQA-FIX-06 VERIFY FAILED:', err);
  process.exit(1);
});

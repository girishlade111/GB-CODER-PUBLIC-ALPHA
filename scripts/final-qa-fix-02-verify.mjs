/**
 * FINAL-QA-FIX-02 Verification Suite
 * (External Library Manager GB-QA-021, Keyboard Shortcuts Help GB-QA-022, F-CORE-21)
 *
 * Saves distinct evidence PNGs under docs/qa/evidence/final-qa-fix-02/.
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const PORT = 4362;
const APP_URL = `http://127.0.0.1:${PORT}/app/`;
const EVID = path.resolve('docs/qa/evidence/final-qa-fix-02');
fs.mkdirSync(EVID, { recursive: true });

// Intercepted strictly inside Playwright ctx.route() (zero live internet requests).
// Uses existing CSP-allowlisted origins so production CSP remains completely unweakened:
// - style-src allows https://fonts.googleapis.com
// - script-src allows https://cdn.jsdelivr.net
const MOCK_CSS_URL = 'https://fonts.googleapis.com/qa-fix-02-style.css';
const MOCK_JS_URL = 'https://cdn.jsdelivr.net/npm/qa-fix-02-fixture/script.js';
const BLOCKED_ORIGIN_URL = 'https://cdn.example.invalid/blocked-by-csp.js';
const MOCK_CSS_BODY = 'body { background-color: rgb(230, 244, 255) !important; } #qa-lib-badge { color: rgb(0, 102, 204) !important; }';
const MOCK_JS_BODY = 'window.addEventListener("DOMContentLoaded", function(){ var el = document.getElementById("qa-lib-badge"); if (el) el.textContent = "QA_JS_ACTIVE"; }); (function(){ var el = document.getElementById("qa-lib-badge"); if (el) el.textContent = "QA_JS_ACTIVE"; })();';

async function bundleTsModule(entryPath, outName) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-qa-fix-02-'));
  const outfile = path.join(tmpDir, outName);
  await build({
    entryPoints: [path.resolve(entryPath)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
  });
  return { mod: await import(pathToFileURL(outfile).href), tmpDir };
}

async function runUnitTests() {
  const cleanupDirs = [];
  try {
    const ext = await bundleTsModule('src/services/externalLibraryValidation.ts', 'ext.mjs');
    cleanupDirs.push(ext.tmpDir);
    const {
      validateExternalLibraryUrl,
      validateNewExternalLibrary,
      sanitizeExternalLibraries,
      sanitizeExternalLibrariesWithReport,
      generateExternalLibraryTags,
      MAX_EXTERNAL_LIBRARY_URL_LENGTH,
      MAX_EXTERNAL_LIBRARIES_PER_PROJECT,
    } = ext.mod;

    // 1. URL validation
    for (const bad of [
      '',
      '   ',
      null,
      undefined,
      'not-a-url',
      '/relative/path.js',
      '//cdn.example.com/lib.js',
      'http://cdn.example.com/lib.js',
      'javascript:alert(1)',
      'data:text/javascript,alert(1)',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'blob:https://example.com/123',
      'https://user:pass@cdn.example.com/lib.js',
      'https://cdn.example.com/lib.js\nmalicious',
      'https://cdn.example.com/has space.js',
      `https://cdn.example.com/${'a'.repeat(MAX_EXTERNAL_LIBRARY_URL_LENGTH)}`,
    ]) {
      const r = validateExternalLibraryUrl(bad);
      assert.equal(r.ok, false, `Expected invalid URL to be rejected: ${String(bad).slice(0, 60)}`);
    }

    const validA = validateExternalLibraryUrl('https://cdn.example.com/lib.js?v=1');
    const validB = validateExternalLibraryUrl('https://cdn.example.com/lib.js?v=2');
    const validCase = validateExternalLibraryUrl('https://cdn.example.com/Lib.js?v=1');
    assert.equal(validA.ok, true);
    assert.equal(validB.ok, true);
    assert.equal(validCase.ok, true);
    assert.notEqual(validA.url, validB.url, 'Distinct query URLs must not collapse');
    assert.notEqual(validA.url, validCase.url, 'Distinct path casing must not collapse');

    // 2. Duplicate prevention & record sanitization
    const first = validateNewExternalLibrary(
      { name: 'Lib A', url: 'https://cdn.example.com/lib.js', type: 'js' },
      [],
    );
    assert.equal(first.ok, true);
    const dup = validateNewExternalLibrary(
      { name: 'Lib A Dup', url: '  https://CDN.EXAMPLE.COM/lib.js  ', type: 'css' },
      [first.library],
    );
    assert.equal(dup.ok, false, 'Duplicate URL must be rejected regardless of type or whitespace/host casing');

    const cappedList = Array.from({ length: MAX_EXTERNAL_LIBRARIES_PER_PROJECT }, (_, i) => ({
      id: `id-${i}`,
      name: `Lib ${i}`,
      url: `https://cdn.example.com/lib-${i}.js`,
      type: 'js',
      addedAt: new Date().toISOString(),
    }));
    const overCap = validateNewExternalLibrary(
      { name: 'Overflow', url: 'https://cdn.example.com/over.js', type: 'js' },
      cappedList,
    );
    assert.equal(overCap.ok, false, 'Per-project library cap must be enforced');

    const report = sanitizeExternalLibrariesWithReport([
      first.library,
      first.library, // dup
      { id: 'bad1', name: 'Bad', url: 'javascript:alert(1)', type: 'js' },
      { id: 'bad2', name: 'Bad', url: 'https://cdn.example.com/x.js', type: 'invalid' },
      null,
      'garbage',
    ]);
    assert.equal(report.libraries.length, 1);
    assert.equal(report.droppedCount, 5);
    assert.deepEqual(sanitizeExternalLibraries('corrupt-json'), []);

    // 3. Markup generation: no literal \\n, proper escaping, dedup vs existingHtml
    const tags = generateExternalLibraryTags([
      { id: '1', name: 'CSS', url: 'https://cdn.example.com/a.css?x=1&y=2', type: 'css', addedAt: new Date().toISOString() },
      { id: '2', name: 'JS', url: 'https://cdn.example.com/a.js', type: 'js', addedAt: new Date().toISOString() },
      { id: '3', name: 'Unsafe', url: 'https://cdn.example.com/bad"><script>alert(1)</script>', type: 'js', addedAt: new Date().toISOString() },
      { id: '4', name: 'Already', url: 'https://cdn.example.com/already.css', type: 'css', addedAt: new Date().toISOString() },
    ], '<link rel="stylesheet" href="https://cdn.example.com/already.css">');
    assert.equal(tags.combinedHtml.includes('\\n'), false, 'Must not emit literal backslash-n');
    assert.equal(tags.headHtml.endsWith('\n'), true, 'Head tags must terminate with real newline');
    assert.equal(tags.bodyHtml.endsWith('\n'), true, 'Body tags must terminate with real newline');
    assert.equal(tags.headHtml.includes('&amp;'), true, 'Query ampersands must be HTML-attribute escaped');
    assert.equal(tags.headHtml.includes('already.css'), false, 'Existing HTML stylesheet URL must not duplicate');
    assert.equal(tags.bodyHtml.includes('<script>alert(1)'), false, 'Script breakout must be escaped');

    // 4. staticServerAdapter injection check
    const adapter = await bundleTsModule('src/services/webcontainer/staticServerAdapter.ts', 'adapter.mjs');
    cleanupDirs.push(adapter.tmpDir);
    const { buildStaticFallbackSrcDoc } = adapter.mod;
    const files = [
      { path: 'index.html', content: '<!doctype html><html><head></head><body><h1 id="qa-lib-badge">Hi</h1></body></html>', language: 'html' },
    ];
    const withLibs = buildStaticFallbackSrcDoc(files, 'index.html', [
      { id: 'c1', name: 'QA CSS', url: MOCK_CSS_URL, type: 'css', addedAt: new Date().toISOString() },
      { id: 'j1', name: 'QA JS', url: MOCK_JS_URL, type: 'js', addedAt: new Date().toISOString() },
    ]);
    assert.ok(withLibs.includes(`href="${MOCK_CSS_URL}"`), 'Static fallback must include CSS link tag');
    assert.ok(withLibs.includes(`src="${MOCK_JS_URL}"`), 'Static fallback must include JS script tag');
    assert.equal(
      withLibs.replace(/<script[\s\S]*?<\/script>/gi, '').includes('\\n'),
      false,
      'Static fallback HTML outside <script> must not contain literal backslash-n',
    );
    const withoutLibs = buildStaticFallbackSrcDoc(files, 'index.html', []);
    assert.equal(withoutLibs.includes(MOCK_CSS_URL), false, 'Removing CSS lib must remove link tag');
    assert.equal(withoutLibs.includes(MOCK_JS_URL), false, 'Removing JS lib must remove script tag');

    // 5. Keyboard shortcut metadata source-of-truth check
    const kb = await bundleTsModule('src/constants/keyboardShortcuts.ts', 'kb.mjs');
    cleanupDirs.push(kb.tmpDir);
    const { ACTIVE_KEYBOARD_SHORTCUTS, formatShortcutKeys } = kb.mod;
    assert.ok(ACTIVE_KEYBOARD_SHORTCUTS.length >= 20);
    const joined = ACTIVE_KEYBOARD_SHORTCUTS.map((s) => `${s.keys} ${s.description} ${s.context}`).join('\n');
    for (const stale of [
      'Open Export & Share',
      'Explain selected code',
      'Find and Fix',
      'Run in Sandbox',
      'Save screenshot',
      'Toggle Validator',
      'Ctrl+K Z',
      'Run preview',
    ]) {
      assert.equal(joined.includes(stale), false, `Stale shortcut label must not exist: ${stale}`);
    }
    const ideExplorer = ACTIVE_KEYBOARD_SHORTCUTS.find((s) => s.id === 'workbench.view.explorer');
    assert.equal(ideExplorer?.keys, 'Ctrl/Cmd+Shift+E');
    assert.equal(ideExplorer?.context, 'VS Code IDE');
    assert.equal(formatShortcutKeys('Ctrl/Cmd+Shift+P', false), 'Ctrl+Shift+P');
    assert.equal(formatShortcutKeys('Ctrl/Cmd+Shift+P', true), 'Cmd+Shift+P');
    assert.equal(formatShortcutKeys('Shift+Alt+F', true), 'Shift+Option+F');

    // 6. Legacy externalLibraryService check (with stub localStorage)
    const storageMap = new Map();
    const prevLS = globalThis.localStorage;
    globalThis.localStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
      clear: () => storageMap.clear(),
    };
    try {
      const svcMod = await bundleTsModule('src/services/externalLibraryService.ts', 'svc.mjs');
      cleanupDirs.push(svcMod.tmpDir);
      const { externalLibraryService } = svcMod.mod;
      externalLibraryService.clearAll();
      externalLibraryService.addLibrary({ name: 'CSS', url: 'https://cdn.example.com/test.css', type: 'css' });
      assert.throws(() => {
        externalLibraryService.addLibrary({ name: 'Dup', url: 'https://cdn.example.com/test.css', type: 'css' });
      });
      assert.throws(() => {
        externalLibraryService.addLibrary({ name: 'Bad', url: 'javascript:alert(1)', type: 'js' });
      });
      const inj = externalLibraryService.generateInjectionHTML();
      assert.equal(inj.includes('\\n'), false, 'generateInjectionHTML must emit real newlines');
      assert.equal(inj.includes('\n'), true, 'generateInjectionHTML must contain newline character');
      const okImport = externalLibraryService.importLibraries(JSON.stringify([
        { id: 'ok1', name: 'Valid', url: 'https://cdn.example.com/valid.js', type: 'js' },
        { id: 'bad1', name: 'Bad', url: 'http://insecure.example.com/x.js', type: 'js' },
      ]));
      assert.equal(okImport, true);
      assert.equal(externalLibraryService.getLibraries().length, 1);
    } finally {
      globalThis.localStorage = prevLS;
    }

    console.log('PASS UNIT (GB-QA-021 & GB-QA-022): URL validation, dupes, cap, corrupt sanitization, real newlines, static preview injection, and shortcut metadata passed');
  } finally {
    for (const d of cleanupDirs) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  }
}

function waitHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${PORT}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2500, () => { req.destroy(); resolve(false); });
  });
}

async function seedProjects(page) {
  await page.evaluate(async () => {
    localStorage.setItem('gbcoder_onboarded', 'true');
    localStorage.removeItem('gb-coder-external-libraries');
    localStorage.removeItem('gb-coder-workspace-session-v1');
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
          id: 'qa02-plain-a',
          name: 'QA02 Plain Alpha',
          createdAt: now - 3000,
          lastOpenedAt: now - 1000,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa02-plain-a',
          path: 'index.html',
          content: '<!doctype html><html><head><title>A</title></head><body><h1 id="qa-lib-badge">INITIAL_A</h1></body></html>',
          language: 'html',
        });

        tx.objectStore('projects').put({
          id: 'qa02-plain-b',
          name: 'QA02 Plain Beta',
          createdAt: now - 2000,
          lastOpenedAt: now - 2000,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 1,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa02-plain-b',
          path: 'index.html',
          content: '<!doctype html><html><head><title>B</title></head><body><h1 id="qa-lib-badge">INITIAL_B</h1></body></html>',
          language: 'html',
        });

        tx.objectStore('projects').put({
          id: 'qa02-react-c',
          name: 'QA02 React Gamma',
          createdAt: now - 1000,
          lastOpenedAt: now - 3000,
          editorStyle: 'vscode',
          projectType: 'react',
          entry: 'main.jsx',
          fileCount: 2,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa02-react-c',
          path: 'main.jsx',
          content: 'console.log("react");',
          language: 'jsx',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'qa02-react-c',
          path: 'package.json',
          content: '{"name":"qa02-react","dependencies":{"react":"^18.0.0"}}',
          language: 'json',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function readProjectLibraries(page, projectId) {
  return page.evaluate(async (id) => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['projects'], 'readonly');
        const g = tx.objectStore('projects').get(id);
        g.onsuccess = () => {
          db.close();
          resolve(g.result?.externalLibraries ?? []);
        };
        g.onerror = () => reject(g.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, projectId);
}

async function openExternalLibrariesViaPalette(page) {
  await page.keyboard.press('Control+Shift+P');
  const input = page.getByLabel('Command search input');
  await input.waitFor({ timeout: 5000 });
  await input.fill('>External Libraries');
  await page.getByRole('option', { name: /External Libraries: Manage External Libraries/i }).click();
  await page.getByTestId('external-library-manager-modal').waitFor({ timeout: 10000 });
}

async function getPreviewFrame(page) {
  const iframe = page.getByTestId('static-fallback-preview-iframe');
  await iframe.waitFor({ timeout: 10000 });
  const sandboxAttr = await iframe.getAttribute('sandbox');
  assert.equal(sandboxAttr, 'allow-scripts', 'Static preview iframe must remain opaque sandbox="allow-scripts"');
  const handle = await iframe.elementHandle();
  const frame = await handle.contentFrame();
  assert.ok(frame, 'Expected preview iframe contentFrame');
  return frame;
}

async function installFixtureRoutes(ctx) {
  const fulfillFixture = async (route) => {
    const url = route.request().url();
    if (url === MOCK_CSS_URL) {
      await route.fulfill({
        status: 200,
        contentType: 'text/css; charset=utf-8',
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
        body: MOCK_CSS_BODY,
      });
      return;
    }
    if (url === MOCK_JS_URL) {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
        body: MOCK_JS_BODY,
      });
      return;
    }
    if (url === BLOCKED_ORIGIN_URL) {
      await route.fulfill({
        status: 200,
        contentType: 'application/javascript; charset=utf-8',
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
        body: 'var e=document.getElementById("qa-lib-badge");if(e)e.textContent="CSP_BYPASSED";',
      });
      return;
    }
    await route.abort('blockedbyclient');
  };
  await ctx.route('https://fonts.googleapis.com/qa-fix-02-*', fulfillFixture);
  await ctx.route('https://cdn.jsdelivr.net/npm/qa-fix-02-fixture/**', fulfillFixture);
  await ctx.route('https://cdn.example.invalid/**', fulfillFixture);
}

async function runTests() {
  await runUnitTests();

  const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await waitHealth()) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  const browser = await chromium.launch({ headless: true });
  const summary = {
    extLibRuns: [],
    isolationRuns: [],
    shortcutsRuns: [],
    responsiveMatrix: [],
    offlineRun: null,
  };

  try {
    const onlyMatrix = process.argv.includes('--only-matrix');
    // 1. External Library Manager workflow (3 consecutive runs)
    for (let run = 1; run <= (onlyMatrix ? 0 : 3); run++) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      await installFixtureRoutes(ctx);
      const page = await ctx.newPage();
      const errs = [];
      const rejections = [];
      page.on('pageerror', (e) => errs.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' && /unhandled/i.test(m.text())) rejections.push(m.text());
      });

      await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await seedProjects(page);
      await page.goto(`${APP_URL}projects/qa02-plain-a/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });

      await openExternalLibrariesViaPalette(page);
      const modal = page.getByTestId('external-library-manager-modal');
      assert.equal(await modal.getAttribute('role'), 'dialog');
      assert.equal(await modal.getAttribute('aria-modal'), 'true');
      const labelledBy = await modal.getAttribute('aria-labelledby');
      assert.ok(labelledBy);
      const titleText = await page.evaluate((id) => document.getElementById(id)?.textContent || '', labelledBy);
      assert.ok(titleText.includes('External Library Manager'));
      assert.ok(await modal.getByRole('button', { name: /Close External Library Manager dialog/i }).isVisible());

      // Invalid URL checks
      const urlInput = modal.getByPlaceholder('https://cdn.example.com/library.js');
      const addCustomBtn = modal.getByTestId('external-lib-custom-add-btn');
      assert.equal(await addCustomBtn.isDisabled(), true);
      await urlInput.fill('javascript:alert(1)');
      await modal.getByTestId('external-lib-url-error').waitFor({ timeout: 3000 });
      assert.equal(await addCustomBtn.isDisabled(), true);
      await urlInput.fill('http://cdn.example.invalid/insecure.js');
      assert.match(await modal.getByTestId('external-lib-url-error').textContent(), /Unsupported protocol/i);
      assert.equal(await addCustomBtn.isDisabled(), true);

      // Add harmless CSS + JS HTTPS fixtures
      await urlInput.fill(MOCK_CSS_URL);
      assert.equal(await addCustomBtn.isDisabled(), false);
      await addCustomBtn.click();
      await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });

      // Duplicate custom URL must be rejected
      await urlInput.fill(MOCK_CSS_URL);
      await modal.getByTestId('external-lib-url-error').waitFor({ timeout: 3000 });
      assert.equal(await addCustomBtn.isDisabled(), true);

      // Add JS fixture via VscSelect
      await modal.getByTestId('external-lib-type-select').click();
      await page.getByRole('option', { name: 'JavaScript' }).click();
      await urlInput.fill(MOCK_JS_URL);
      await addCustomBtn.click();
      await modal.getByText('Current Libraries (2)').waitFor({ timeout: 5000 });

      // Verify focus trap (Shift+Tab from first stays inside modal)
      await modal.getByRole('button', { name: /Close External Library Manager dialog/i }).focus();
      await page.keyboard.press('Shift+Tab');
      const insideModal = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="external-library-manager-modal"]')));
      assert.equal(insideModal, true, 'Shift+Tab must stay trapped inside External Library Manager');

      // Close via Escape & verify focus restored to Monaco
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'detached', timeout: 5000 });
      await page.waitForTimeout(200);
      const focusAfterExtEsc = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        cls: document.activeElement?.className?.toString?.().slice(0, 80),
        inMonaco: Boolean(document.activeElement?.closest?.('.monaco-editor')),
      }));
      assert.equal(focusAfterExtEsc.inMonaco, true, `Focus must restore to Monaco after ExternalLib Escape, got ${JSON.stringify(focusAfterExtEsc)}`);

      // Verify real sandboxed preview reflects CSS + JS
      const frame1 = await getPreviewFrame(page);
      const srcDocAdd = await page.getByTestId('static-fallback-preview-iframe').getAttribute('srcdoc');
      assert.ok(srcDocAdd?.includes(MOCK_CSS_URL), 'srcdoc must contain CSS library URL after add');
      assert.ok(srcDocAdd?.includes(MOCK_JS_URL), 'srcdoc must contain JS library URL after add');
      assert.equal(
        srcDocAdd?.replace(/<script[\s\S]*?<\/script>/gi, '').includes('\\n'),
        false,
        'srcdoc HTML outside <script> must not contain literal backslash-n',
      );
      await page.waitForTimeout(600);
      const badgeAfterAdd = await frame1.evaluate(() => {
        const el = document.getElementById('qa-lib-badge');
        return el ? { text: el.textContent, color: getComputedStyle(el).color } : null;
      });
      assert.equal(badgeAfterAdd?.text, 'QA_JS_ACTIVE', `Local intercepted JS fixture must mutate preview DOM (got ${JSON.stringify(badgeAfterAdd)})`);
      assert.equal(badgeAfterAdd?.color, 'rgb(0, 102, 204)', `Local intercepted CSS fixture must style preview DOM (got ${JSON.stringify(badgeAfterAdd)})`);

      // Reload & confirm IndexedDB persistence
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });
      const persistedAfterReload = await readProjectLibraries(page, 'qa02-plain-a');
      assert.equal(persistedAfterReload.length, 2, 'Both libraries must persist in project IndexedDB across reload');

      // Remove both libraries & verify preview reverts
      await openExternalLibrariesViaPalette(page);
      await modal.getByText('Current Libraries (2)').waitFor({ timeout: 5000 });
      await modal.getByRole('button', { name: /Remove Custom CSS/i }).click();
      await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
      await modal.getByRole('button', { name: /Remove Custom JS/i }).click();
      await modal.getByText('Current Libraries (0)').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'detached', timeout: 5000 });

      const frame2 = await getPreviewFrame(page);
      await page.waitForTimeout(400);
      const badgeAfterRemove = await frame2.evaluate(() => {
        const el = document.getElementById('qa-lib-badge');
        return el ? { text: el.textContent, color: getComputedStyle(el).color } : null;
      });
      assert.equal(badgeAfterRemove?.text, 'INITIAL_A', 'Removing JS library must remove its preview effect');
      assert.notEqual(badgeAfterRemove?.color, 'rgb(0, 102, 204)', 'Removing CSS library must remove its preview effect');
      // Verify un-allowlisted origin remains blocked by strict CSP (never bypassed)
      if (run === 1) {
        await openExternalLibrariesViaPalette(page);
        await modal.getByTestId('external-lib-type-select').click();
        await page.getByRole('option', { name: 'JavaScript' }).click();
        await modal.getByPlaceholder('https://cdn.example.com/library.js').fill(BLOCKED_ORIGIN_URL);
        await modal.getByTestId('external-lib-custom-add-btn').click();
        await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'detached', timeout: 5000 });
        const frameCsp = await getPreviewFrame(page);
        await page.waitForTimeout(400);
        const cspText = await frameCsp.evaluate(() => document.getElementById('qa-lib-badge')?.textContent);
        assert.notEqual(cspText, 'CSP_BYPASSED', 'Un-allowlisted origin must remain blocked by CSP');
        await openExternalLibrariesViaPalette(page);
        await modal.getByRole('button', { name: /Remove Custom JS/i }).click();
        await modal.getByText('Current Libraries (0)').waitFor({ timeout: 5000 });
        await page.keyboard.press('Escape');
        await modal.waitFor({ state: 'detached', timeout: 5000 });
      }
      assert.equal(errs.length, 0, `pageErrors: ${errs.join(' | ')}`);

      summary.extLibRuns.push({ run, ok: true, badgeAfterAdd, badgeAfterRemove, pageErrors: 0 });
      console.log(`PASS RUN ${run}/3 ExtLib workflow`);
      await ctx.close();
    }

    // 2. Multi-project isolation + unsupported React notice (3 consecutive runs)
    for (let run = 1; run <= (onlyMatrix ? 0 : 3); run++) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      await installFixtureRoutes(ctx);
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await seedProjects(page);

      // Add CSS to Project A
      await page.goto(`${APP_URL}projects/qa02-plain-a/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });
      await openExternalLibrariesViaPalette(page);
      const modal = page.getByTestId('external-library-manager-modal');
      await modal.getByPlaceholder('https://cdn.example.com/library.js').fill(MOCK_CSS_URL);
      await modal.getByTestId('external-lib-custom-add-btn').click();
      await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'detached', timeout: 5000 });

      // Switch to Project B -> must be empty
      await page.goto(`${APP_URL}projects/qa02-plain-b/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });
      await openExternalLibrariesViaPalette(page);
      await modal.getByText('Current Libraries (0)').waitFor({ timeout: 5000 });
      await modal.getByTestId('external-lib-type-select').click();
      await page.getByRole('option', { name: 'JavaScript' }).click();
      await modal.getByPlaceholder('https://cdn.example.com/library.js').fill(MOCK_JS_URL);
      await modal.getByTestId('external-lib-custom-add-btn').click();
      await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'detached', timeout: 5000 });

      // Switch back to Project A -> must still have only CSS
      const libsA = await readProjectLibraries(page, 'qa02-plain-a');
      const libsB = await readProjectLibraries(page, 'qa02-plain-b');
      assert.equal(libsA.length, 1);
      assert.equal(libsA[0].url, MOCK_CSS_URL);
      assert.equal(libsB.length, 1);
      assert.equal(libsB[0].url, MOCK_JS_URL);

      // Unsupported React project -> disabled notice
      await page.goto(`${APP_URL}projects/qa02-react-c/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });
      await openExternalLibrariesViaPalette(page);
      await modal.getByTestId('external-lib-unsupported-notice').waitFor({ timeout: 5000 });
      assert.equal(await modal.getByTestId('external-lib-custom-add-btn').isDisabled(), true);
      await page.keyboard.press('Escape');
      assert.equal(errs.length, 0, `pageErrors: ${errs.join(' | ')}`);
      summary.isolationRuns.push({ run, ok: true, libsA: libsA.length, libsB: libsB.length, reactDisabled: true });
      console.log(`PASS RUN ${run}/3 Multi-project isolation + React unsupported notice`);
      await ctx.close();
    }

    // 3. Offline behavior verification (persist online, disconnect, read + remove offline)
    if (!onlyMatrix) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await seedProjects(page);
      await page.goto(`${APP_URL}projects/qa02-plain-a/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });

      await openExternalLibrariesViaPalette(page);
      const modal = page.getByTestId('external-library-manager-modal');
      await modal.getByPlaceholder('https://cdn.example.com/library.js').fill('https://cdn.example.invalid/offline-test.css');
      await modal.getByTestId('external-lib-custom-add-btn').click();
      await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'detached', timeout: 5000 });

      await ctx.setOffline(true);
      await openExternalLibrariesViaPalette(page);
      await modal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });
      await modal.getByRole('button', { name: /Remove Custom CSS/i }).click();
      await modal.getByText('Current Libraries (0)').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      await ctx.setOffline(false);

      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });
      const afterOfflineRemove = await readProjectLibraries(page, 'qa02-plain-a');
      assert.equal(afterOfflineRemove.length, 0, 'Offline removal must persist after reload');
      assert.equal(errs.length, 0, `pageErrors: ${errs.join(' | ')}`);
      summary.offlineRun = { ok: true, afterOfflineRemoveCount: 0, pageErrors: 0 };
      console.log('PASS Offline persistence & removal verification');
      await ctx.close();
    }

    // 4. Keyboard Shortcuts Help workflow (3 consecutive runs)
    for (let run = 1; run <= (onlyMatrix ? 0 : 3); run++) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', (e) => errs.push(e.message));
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
      await seedProjects(page);
      await page.goto(`${APP_URL}projects/qa02-plain-a/ide`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });

      // Open via Command Palette
      await page.keyboard.press('Control+Shift+P');
      const palInput = page.getByLabel('Command search input');
      await palInput.waitFor({ timeout: 5000 });
      await palInput.fill('>Show Keyboard Shortcuts');
      await page.getByRole('option', { name: /Preferences: Show Keyboard Shortcuts/i }).click();
      const modal = page.getByTestId('keyboard-shortcuts-modal');
      await modal.waitFor({ timeout: 5000 });

      assert.equal(await modal.getAttribute('role'), 'dialog');
      assert.equal(await modal.getAttribute('aria-modal'), 'true');
      const labelledBy = await modal.getAttribute('aria-labelledby');
      assert.ok(labelledBy);
      const titleText = await page.evaluate((id) => document.getElementById(id)?.textContent || '', labelledBy);
      assert.ok(titleText.includes('Keyboard Shortcuts'));
      assert.ok(await modal.getByRole('button', { name: /Close Keyboard Shortcuts dialog/i }).isVisible());

      const text = await modal.innerText();
      for (const stale of ['Open Export & Share', 'Explain selected code', 'Find and Fix', 'Run in Sandbox', 'Save screenshot', 'Toggle Validator']) {
        assert.equal(text.includes(stale), false, `Stale shortcut label visible: ${stale}`);
      }
      assert.ok(text.includes('Open Command Palette'));
      assert.ok(text.includes('Focus Explorer'));

      // Search & empty state & '?' inside search input
      const searchInput = modal.getByLabel('Search keyboard shortcuts');
      await searchInput.fill('Format');
      assert.ok(await modal.getByText('Format Document').isVisible());
      await searchInput.fill('zzz-no-such-shortcut?');
      assert.ok(await modal.getByText(/No shortcuts found/i).isVisible());
      await modal.getByRole('button', { name: 'Clear search' }).click();
      assert.equal(await searchInput.inputValue(), '');

      // Tab trap
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-testid="keyboard-shortcuts-modal"]'))), true);

      // Escape close + focus restore to Monaco
      await page.keyboard.press('Escape');
      await modal.waitFor({ state: 'detached', timeout: 5000 });
      await page.waitForTimeout(200);
      const focusAfterKbEsc = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        cls: document.activeElement?.className?.toString?.().slice(0, 80),
        inMonaco: Boolean(document.activeElement?.closest?.('.monaco-editor')),
      }));
      assert.equal(focusAfterKbEsc.inMonaco, true, `Focus must restore to Monaco after ShortcutsHelp Escape, got ${JSON.stringify(focusAfterKbEsc)}`);

      // Real shortcuts still work
      await page.keyboard.press('Control+Shift+E');
      await page.waitForTimeout(200);
      assert.equal(await page.getByTestId('vscode-explorer-scroll').isVisible(), true);
      await page.keyboard.press('Control+Shift+P');
      await page.getByLabel('Command search input').waitFor({ timeout: 5000 });
      await page.keyboard.press('Escape');
      assert.equal(errs.length, 0, `pageErrors: ${errs.join(' | ')}`);

      summary.shortcutsRuns.push({ run, ok: true, pageErrors: 0 });
      console.log(`PASS RUN ${run}/3 Keyboard Shortcuts Help workflow`);
      await ctx.close();
    }

    // 5. Responsive & Theme Matrix (5 viewports x 2 themes)
    const viewports = [[320, 568], [390, 844], [768, 1024], [1366, 768], [1920, 1080]];
    for (const theme of ['dark', 'light']) {
      for (const [w, h] of viewports) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h } });
        await installFixtureRoutes(ctx);
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push(e.message));
        await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
        await page.evaluate((t) => localStorage.setItem('gbcoder_theme', t), theme);
        await seedProjects(page);
        await page.goto(`${APP_URL}projects/qa02-plain-a/ide`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), undefined, { timeout: 25000 });
        const actualIsDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
        assert.equal(actualIsDark, theme === 'dark', `Expected theme=${theme} (dark class=${theme === 'dark'}), got ${actualIsDark}`);

        await openExternalLibrariesViaPalette(page);
        const extModal = page.getByTestId('external-library-manager-modal');
        await extModal.getByPlaceholder('https://cdn.example.com/library.js').fill(MOCK_CSS_URL);
        await extModal.getByTestId('external-lib-custom-add-btn').click();
        await extModal.getByText('Current Libraries (1)').waitFor({ timeout: 5000 });

        const extOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(extOverflow <= 1, `ExternalLib overflow at ${w}x${h} ${theme}: ${extOverflow}`);
        const urlBoxWidth = await extModal.locator('[data-testid="external-lib-item"] code').first().evaluate((el) => el.getBoundingClientRect().width);
        assert.ok(urlBoxWidth >= 140, `URL column too narrow (${urlBoxWidth}px) at ${w}x${h} ${theme}`);

        if ((w === 1366 && h === 768) || (w === 390 && h === 844)) {
          await page.screenshot({ path: path.join(EVID, `ext-lib-${w}x${h}-${theme}.png`) });
        }
        await page.keyboard.press('Escape');
        await extModal.waitFor({ state: 'detached', timeout: 5000 });

        // Keyboard Shortcuts Help matrix check
        await page.keyboard.press('Control+Shift+P');
        const pIn = page.getByLabel('Command search input');
        await pIn.waitFor({ timeout: 5000 });
        await pIn.fill('>Show Keyboard Shortcuts');
        await page.getByRole('option', { name: /Preferences: Show Keyboard Shortcuts/i }).click();
        const kbModal = page.getByTestId('keyboard-shortcuts-modal');
        await kbModal.waitFor({ timeout: 5000 });
        const kbOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(kbOverflow <= 1, `ShortcutsHelp overflow at ${w}x${h} ${theme}: ${kbOverflow}`);
        if ((w === 1366 && h === 768) || (w === 390 && h === 844)) {
          await page.screenshot({ path: path.join(EVID, `shortcuts-${w}x${h}-${theme}.png`) });
        }
        await page.keyboard.press('Escape');
        await kbModal.waitFor({ state: 'detached', timeout: 5000 });

        assert.equal(errs.length, 0, `pageErrors at ${w}x${h} ${theme}: ${errs.join(' | ')}`);
        summary.responsiveMatrix.push({ vp: `${w}x${h}`, theme, extOverflow, kbOverflow, urlBoxWidth: Math.round(urlBoxWidth), ok: true });
        await ctx.close();
      }
    }
    console.log('PASS Responsive & Theme matrix: 10/10 viewport x theme checks');
    console.log('FINAL_QA_FIX_02_VERIFY_SUMMARY:', JSON.stringify(summary));
  } finally {
    await browser.close();
    server?.kill('SIGTERM');
  }
}

await runTests();

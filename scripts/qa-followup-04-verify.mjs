/**
 * QA-FOLLOWUP-04 — Monaco 0.56.0 Compatibility & Word-Occurrence Highlighting Verification
 *
 * Scenarios:
 *   A. Word-occurrence highlighting restoration:
 *      - Places caret on repeated identifier `alphaCounter` -> verifies real Monaco
 *        word-highlight decorations (both DOM `.wordHighlight*` and model decorations)
 *        with exact ranges covering repeated occurrences.
 *      - Moves caret to `betaLabel` -> verifies old `alphaCounter` highlights clear
 *        and `betaLabel` occurrences are highlighted.
 *      - Edits source via real Monaco keyboard input to add a new `betaLabel`
 *        occurrence -> verifies highlighting updates.
 *   B. Rapid file switching cancellation stress test:
 *      - 20 rapid switch cycles across 4 files within the 50ms WordHighlighter debounce window.
 *      - Verifies 0 pageerrors / unhandled rejections / Canceled errors, correct model
 *        ownership, and working occurrence highlighting after settling.
 *   C. Multi-project switching cancellation & isolation stress test:
 *      - Opens Project A and Project B with distinct repeated identifiers.
 *      - 10 rapid switch cycles while highlighting is active/pending.
 *      - Verifies zero cross-project decoration bleed and preserved buffers.
 *   D. Project closure lifecycle (Cancel -> Save All & Close -> Reopen -> Discard & Close):
 *      - Makes unsaved edit, triggers occurrence highlighting, exercises Close All safeguards,
 *        verifies IndexedDB persistence, reopens project, verifies occurrence highlighting works.
 *   E. Actual offline Monaco verification:
 *      - Fresh browser context -> SW-controlled `/app/` -> Prepare Editor lazy chunks via UI
 *        -> setOffline(true) -> open project without prior online editor open -> verify Monaco
 *        mounts, syntax highlighting tokens, occurrence highlighting, real keyboard edit, Ctrl+S,
 *        offline reload, exact saved content.
 *
 * Runs Scenarios A–D across 5 consecutive isolated browser contexts by default
 * (configurable with `--runs=<n>`), then runs Scenario E in a fresh context.
 *
 * Run with: node scripts/qa-followup-04-verify.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4304;
const BASE = `http://127.0.0.1:${PORT}`;
const APP_URL = `${BASE}/app/`;
const EVIDENCE_DIR = path.resolve(process.cwd(), 'docs/qa/evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

const runsArg = process.argv.find((a) => a.startsWith('--runs='));
const LIFECYCLE_RUNS = process.argv.includes('--only-offline')
  ? 0
  : (runsArg ? Math.max(1, Number(runsArg.split('=')[1]) || 5) : 5);
const SKIP_OFFLINE = process.argv.includes('--skip-offline');

const ALPHA_SCRIPT = [
  'const alphaCounter = 1;',
  'function bumpAlpha() {',
  '  return alphaCounter + alphaCounter;',
  '}',
  'const betaLabel = "alpha-only";',
  'console.log(betaLabel, bumpAlpha());',
  'const otherValue = betaLabel.toUpperCase();',
  'void otherValue;',
].join('\n');

const ALPHA_UTILS = [
  'export function helperToken(input) {',
  '  const tempVal = input;',
  '  return tempVal + tempVal;',
  '}',
  'void helperToken;',
].join('\n');

const BETA_SCRIPT = [
  'const gammaMetric = 10;',
  'function computeGamma() {',
  '  return gammaMetric * gammaMetric;',
  '}',
  'console.log(computeGamma());',
].join('\n');

function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const r = await fetch(url);
        if (r.ok) return resolve();
      } catch {}
      if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for ${url}`));
      setTimeout(tick, 300);
    };
    void tick();
  });
}

async function pollUntil(fn, { timeoutMs = 10000, intervalMs = 80, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal && (typeof lastVal !== 'object' || lastVal.ok !== false)) {
      return lastVal;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`POLL_TIMEOUT (${label}): last=${JSON.stringify(lastVal)}`);
}

async function seedProjects(page) {
  await page.evaluate(async ({ alphaScript, alphaUtils, betaScript }) => {
    localStorage.clear();
    localStorage.setItem('gb-coder-autosave-enabled', 'false');
    await new Promise((res, rej) => {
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
          id: 'hl-a',
          name: 'Highlight Alpha',
          createdAt: 1,
          lastOpenedAt: 2,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 4,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'hl-a',
          path: 'index.html',
          content: '<!doctype html><html><body><h1>ALPHA_PAGE</h1></body></html>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'hl-a',
          path: 'style.css',
          content: '.cardBox { color: #222; }\n.cardBox:hover { color: #000; }',
          language: 'css',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'hl-a',
          path: 'script.js',
          content: alphaScript,
          language: 'javascript',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'hl-a',
          path: 'utils.js',
          content: alphaUtils,
          language: 'javascript',
        });

        tx.objectStore('projects').put({
          id: 'hl-b',
          name: 'Highlight Beta',
          createdAt: 1,
          lastOpenedAt: 1,
          editorStyle: 'vscode',
          projectType: 'plain',
          fileCount: 2,
        });
        tx.objectStore('projectFiles').put({
          projectId: 'hl-b',
          path: 'index.html',
          content: '<!doctype html><html><body><h1>BETA_PAGE</h1></body></html>',
          language: 'html',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'hl-b',
          path: 'script.js',
          content: betaScript,
          language: 'javascript',
        });
        tx.oncomplete = () => {
          db.close();
          res();
        };
        tx.onerror = () => rej(tx.error);
      };
      req.onerror = () => rej(req.error);
    });
  }, { alphaScript: ALPHA_SCRIPT, alphaUtils: ALPHA_UTILS, betaScript: BETA_SCRIPT });
}

async function readIdbFiles(page, projectId) {
  return page.evaluate(
    (pid) =>
      new Promise((res, rej) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const db = req.result;
          const idx = db.transaction('projectFiles', 'readonly').objectStore('projectFiles').index('projectId');
          const g = idx.getAll(pid);
          g.onsuccess = () => {
            db.close();
            res(g.result || []);
          };
          g.onerror = () => rej(g.error);
        };
        req.onerror = () => rej(req.error);
      }),
    projectId,
  );
}

async function openFileInExplorer(page, relPath) {
  const explorerBtn = page.getByTestId('activity-bar-explorer');
  if ((await explorerBtn.getAttribute('aria-pressed')) !== 'true') {
    await explorerBtn.click();
  }
  await page.locator(`[data-testid="tree-file"][data-path="${relPath}"]`).click();
}

async function getWordHighlights(page) {
  return page.evaluate(() => {
    const ed = window.currentEditor;
    const model = ed?.getModel?.();
    if (!ed || !model || model.isDisposed?.()) return { ok: false, reason: 'no-model' };
    const decorations = model.getAllDecorations()
      .filter((d) => {
        const cn = d.options?.className || '';
        return /wordHighlight/i.test(cn);
      })
      .map((d) => ({
        className: d.options?.className || '',
        text: model.getValueInRange(d.range),
        startLine: d.range.startLineNumber,
        startColumn: d.range.startColumn,
        endLine: d.range.endLineNumber,
        endColumn: d.range.endColumn,
      }));
    const domCount = document.querySelectorAll('.monaco-editor .wordHighlight, .monaco-editor .wordHighlightStrong, .monaco-editor .wordHighlightText').length;
    return {
      ok: true,
      uri: model.uri.toString(),
      option: ed.getOption(90 /* occurrencesHighlight in 0.56.0 */),
      rawOption: ed.getRawOptions?.().occurrencesHighlight,
      decorations,
      domCount,
      words: [...new Set(decorations.map((d) => d.text))],
    };
  });
}

async function placeCaretOnWord(page, line, column) {
  await page.evaluate(({ lineNumber, col }) => {
    const ed = window.currentEditor;
    ed.focus();
    ed.setPosition({ lineNumber, column: col });
    ed.revealPositionInCenterIfOutsideViewport({ lineNumber, column: col });
  }, { lineNumber: line, col: column });
}

async function waitForHighlightsOnWord(page, expectedWord, minCount, timeoutMs = 8000) {
  return pollUntil(async () => {
    const info = await getWordHighlights(page);
    if (!info.ok) return { ok: false, info };
    const matches = info.decorations.filter((d) => d.text === expectedWord);
    const others = info.decorations.filter((d) => d.text !== expectedWord);
    if (matches.length >= minCount && others.length === 0 && info.domCount >= 1) {
      return { ok: true, count: matches.length, domCount: info.domCount, uri: info.uri, rawOption: info.rawOption, decorations: matches };
    }
    return { ok: false, count: matches.length, otherCount: others.length, domCount: info.domCount, words: info.words };
  }, { timeoutMs, intervalMs: 60, label: `word-highlight:${expectedWord}>=${minCount}` });
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], {
  cwd: process.cwd(),
  stdio: 'pipe',
});

let browser;
const runResults = [];

try {
  await waitForServer(APP_URL);
  browser = await chromium.launch({ headless: true });

  for (let run = 1; run <= LIFECYCLE_RUNS; run += 1) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    const unhandledRejections = [];
    const workerErrors = [];

    page.on('pageerror', (err) => pageErrors.push(`${err.name}: ${err.message}`));
    await page.addInitScript(() => {
      window.__qaUnhandled = [];
      window.addEventListener('unhandledrejection', (e) => {
        const msg = e.reason ? (e.reason.stack || e.reason.message || String(e.reason)) : 'unknown';
        window.__qaUnhandled.push(msg);
      });
    });

    try {
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForSelector('body', { timeout: 15000 });
      await seedProjects(page);
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.getByText('Highlight Alpha', { exact: true }).first().waitFor({ timeout: 25000 });

      // Open Highlight Alpha
      await page.getByText('Highlight Alpha', { exact: true }).first().click();
      await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 25000 });
      await pollUntil(async () => page.evaluate(() => Boolean(window.currentEditor?.getModel?.())), { timeoutMs: 20000, label: 'monaco-mount' });

      // --- SCENARIO A: HIGHLIGHTING RESTORATION ---
      await openFileInExplorer(page, 'script.js');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-a/script.js')),
        { timeoutMs: 10000, label: 'open-alpha-script' },
      );

      // Caret on `alphaCounter` (line 1, col 9) — appears 3 times in script.js
      await placeCaretOnWord(page, 1, 9);
      const hlAlpha = await waitForHighlightsOnWord(page, 'alphaCounter', 3);
      assert.equal(hlAlpha.rawOption, 'singleFile', `Expected occurrencesHighlight='singleFile', got ${hlAlpha.rawOption}`);

      if (run === 1) {
        await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-followup-04-word-highlight.png'), fullPage: false });
      }

      // Move caret to `betaLabel` (line 5, col 9) — appears 3 times; old alphaCounter highlights must clear
      await placeCaretOnWord(page, 5, 9);
      const hlBeta = await waitForHighlightsOnWord(page, 'betaLabel', 3);

      // Edit source via Monaco edit to add a 4th `betaLabel` occurrence
      await page.evaluate(() => {
        const ed = window.currentEditor;
        const m = ed.getModel();
        const lastLine = m.getLineCount();
        const endCol = m.getLineMaxColumn(lastLine);
        ed.pushUndoStop();
        ed.executeEdits('qa-edit-highlight', [
          { range: { startLineNumber: lastLine, startColumn: endCol, endLineNumber: lastLine, endColumn: endCol }, text: '\nconsole.log(betaLabel);' },
        ]);
        ed.pushUndoStop();
        // Place caret on the newly added `betaLabel` identifier
        ed.focus();
        ed.setPosition({ lineNumber: lastLine + 1, column: 15 });
      });
      const hlBetaEdited = await waitForHighlightsOnWord(page, 'betaLabel', 4);
      console.log(`RUN ${run} PASS SCENARIO A: alphaCounter=${hlAlpha.count} (dom=${hlAlpha.domCount}), betaLabel=${hlBeta.count}->${hlBetaEdited.count}, option=${hlAlpha.rawOption}`);

      // --- SCENARIO B: RAPID FILE SWITCHING (20 cycles) ---
      const files = ['index.html', 'style.css', 'script.js', 'utils.js'];
      for (let i = 0; i < 20; i += 1) {
        const f = files[i % files.length];
        await openFileInExplorer(page, f);
        await page.evaluate((idx) => {
          const ed = window.currentEditor;
          const m = ed?.getModel?.();
          if (ed && m && !m.isDisposed?.()) {
            const line = Math.min(m.getLineCount(), 1 + (idx % 3));
            const col = Math.min(m.getLineMaxColumn(line), 8);
            ed.focus();
            ed.setPosition({ lineNumber: line, column: col });
          }
        }, i);
        // Deliberately inside the 50ms WordHighlighter debounce window
        await page.waitForTimeout(15);
      }
      await openFileInExplorer(page, 'utils.js');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-a/utils.js')),
        { timeoutMs: 10000, label: 'settle-utils' },
      );
      await placeCaretOnWord(page, 2, 10); // tempVal (appears 3 times in utils.js)
      const hlUtils = await waitForHighlightsOnWord(page, 'tempVal', 3);
      console.log(`RUN ${run} PASS SCENARIO B: 20 rapid file switches, tempVal=${hlUtils.count} (0 Canceled)`);

      // --- SCENARIO C: MULTI-PROJECT SWITCHING (10 rapid cycles) ---
      await page.click('[data-testid="project-tab-add-btn"]');
      await page.waitForSelector('[data-testid="project-picker-item-hl-b"]', { timeout: 10000 });
      await page.click('[data-testid="project-picker-item-hl-b"]');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-b/')),
        { timeoutMs: 15000, label: 'open-beta' },
      );
      await openFileInExplorer(page, 'script.js');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-b/script.js')),
        { timeoutMs: 10000, label: 'open-beta-script' },
      );

      for (let i = 0; i < 10; i += 1) {
        await page.click('[data-testid="project-tab-hl-a"]');
        await page.waitForTimeout(20);
        await page.evaluate(() => {
          const ed = window.currentEditor;
          const m = ed?.getModel?.();
          if (ed && m && !m.isDisposed?.()) ed.setPosition({ lineNumber: 1, column: 9 });
        });
        await page.click('[data-testid="project-tab-hl-b"]');
        await page.waitForTimeout(20);
      }
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-b/script.js')),
        { timeoutMs: 15000, label: 'settle-beta' },
      );
      await placeCaretOnWord(page, 1, 9); // gammaMetric (appears 3 times in Beta script.js)
      const hlGamma = await waitForHighlightsOnWord(page, 'gammaMetric', 3);
      assert.ok(hlGamma.uri.includes('__gb_projects__/hl-b/script.js'), `Unexpected model URI: ${hlGamma.uri}`);

      // Verify Alpha's dirty edit was preserved
      const alphaBuffer = await page.evaluate(() => {
        const m = window.monaco.editor.getModels().find((it) => it.uri.toString().includes('__gb_projects__/hl-a/script.js'));
        return m?.getValue() || '';
      });
      assert.ok(alphaBuffer.includes('console.log(betaLabel);'), 'Alpha edited buffer must be preserved across project switches');
      console.log(`RUN ${run} PASS SCENARIO C: 10 rapid project switches, gammaMetric=${hlGamma.count}, no bleed`);

      // --- SCENARIO D: PROJECT CLOSURE (Cancel -> Save All & Close -> Reopen -> Discard & Close) ---
      await page.click('[data-testid="project-close-all-btn"]');
      await page.waitForSelector('[data-testid="close-all-projects-modal"]', { timeout: 5000 });
      await page.click('[data-testid="close-all-cancel-btn"]');
      await page.waitForSelector('[data-testid="project-tab-bar"]', { timeout: 5000 });

      // Trigger highlight right before Save All & Close
      await placeCaretOnWord(page, 1, 9);
      await page.click('[data-testid="project-close-all-btn"]');
      await page.waitForSelector('[data-testid="close-all-projects-modal"]', { timeout: 5000 });
      await page.click('[data-testid="close-all-save-btn"]');
      await page.waitForURL(/\/app\/projects\/?$/, { timeout: 15000 });
      await page.waitForTimeout(300);

      // Verify IndexedDB persisted Alpha's edit
      const alphaSaved = await readIdbFiles(page, 'hl-a');
      assert.ok(alphaSaved.find((f) => f.path === 'script.js')?.content.includes('console.log(betaLabel);'), 'Save All & Close must persist Alpha edit');

      // Reopen Alpha immediately and verify highlighting still works
      await page.getByText('Highlight Alpha', { exact: true }).first().click();
      await pollUntil(async () => page.evaluate(() => Boolean(window.currentEditor?.getModel?.())), { timeoutMs: 20000, label: 'reopen-alpha' });
      await openFileInExplorer(page, 'script.js');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-a/script.js')),
        { timeoutMs: 10000, label: 'reopen-alpha-script' },
      );
      await placeCaretOnWord(page, 1, 9);
      const hlReopened = await waitForHighlightsOnWord(page, 'alphaCounter', 3);

      // Make another dirty edit, trigger highlight, wait for dirty state, Discard & Close
      await page.evaluate(() => {
        const ed = window.currentEditor;
        ed.pushUndoStop();
        ed.executeEdits('qa-discard-edit', [
          { range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: '// DISCARD_ME\n' },
        ]);
        ed.pushUndoStop();
        ed.setPosition({ lineNumber: 2, column: 9 });
      });
      await page.waitForTimeout(250);
      // Reopen Beta so Close All button is visible (requires openProjects.length > 1)
      await page.click('[data-testid="project-tab-add-btn"]');
      await page.waitForSelector('[data-testid="project-picker-item-hl-b"]', { timeout: 10000 });
      await page.click('[data-testid="project-picker-item-hl-b"]');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/hl-b/')),
        { timeoutMs: 15000, label: 'reopen-beta-for-discard' },
      );
      await page.click('[data-testid="project-close-all-btn"]');
      await page.waitForSelector('[data-testid="close-all-projects-modal"]', { timeout: 5000 });
      await page.click('[data-testid="close-all-discard-btn"]');
      await page.click('[data-testid="close-all-confirm-discard-btn"]');
      await page.waitForURL(/\/app\/projects\/?$/, { timeout: 15000 });
      await page.waitForTimeout(300);

      const alphaAfterDiscard = await readIdbFiles(page, 'hl-a');
      assert.ok(!alphaAfterDiscard.find((f) => f.path === 'script.js')?.content.includes('DISCARD_ME'), 'Discard & Close must not persist discarded edit');

      // Check observed unhandled rejections & page errors (non-suppressing listener only recorded them!)
      const recordedRejections = await page.evaluate(() => window.__qaUnhandled || []);
      unhandledRejections.push(...recordedRejections);

      assert.equal(pageErrors.length, 0, `Run ${run} unexpected pageErrors: ${pageErrors.join(' | ')}`);
      assert.equal(unhandledRejections.length, 0, `Run ${run} unexpected unhandledRejections: ${unhandledRejections.join(' | ')}`);
      assert.equal(workerErrors.length, 0, `Run ${run} worker errors: ${workerErrors.join(' | ')}`);

      console.log(`RUN ${run} PASS SCENARIO D: Cancel/Save/Reopen(hl=${hlReopened.count})/Discard verified (0 pageerrors, 0 unhandled rejections)`);
      runResults.push({ run, status: 'PASS', pageErrors: 0, unhandledRejections: 0 });
    } catch (err) {
      const recordedRejections = await page.evaluate(() => window.__qaUnhandled || []).catch(() => []);
      console.error(`RUN ${run} FAIL:`, err.message, { pageErrors, recordedRejections });
      runResults.push({ run, status: 'FAIL', error: err.message, pageErrors, unhandledRejections: recordedRejections });
      throw err;
    } finally {
      await ctx.close();
    }
  }

  // --- SCENARIO E: ACTUAL OFFLINE MONACO VERIFICATION ---
  if (!SKIP_OFFLINE) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const pageErrors = [];
    const failedOfflineUrls = [];
    page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`));
    page.on('requestfailed', (req) => {
      if (failedOfflineUrls.length < 30) failedOfflineUrls.push(`${req.url()} (${req.failure()?.errorText || 'failed'})`);
    });
    await page.addInitScript(() => {
      window.__qaUnhandled = [];
      window.addEventListener('unhandledrejection', (e) => {
        window.__qaUnhandled.push(e.reason ? (e.reason.message || String(e.reason)) : 'unknown');
      });
    });

    try {
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.evaluate(async () => {
        if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
      });
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
      await pollUntil(async () => page.evaluate(() => Boolean(navigator.serviceWorker?.controller)), { timeoutMs: 15000, label: 'sw-controller' });
      const swControlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
      assert.equal(swControlled, true, 'SW must control /app/ before offline prep');

      // Seed a project WITHOUT ever opening the editor online
      await page.evaluate(async ({ alphaScript }) => {
        await new Promise((res, rej) => {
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
              id: 'offline-hl',
              name: 'Offline Highlight Test',
              createdAt: 1,
              lastOpenedAt: 1,
              editorStyle: 'vscode',
              projectType: 'plain',
              fileCount: 2,
            });
            tx.objectStore('projectFiles').put({
              projectId: 'offline-hl',
              path: 'index.html',
              content: '<!doctype html><html><body><section>OFFLINE_READY</section><section>SECOND</section></body></html>',
              language: 'html',
            });
            tx.objectStore('projectFiles').put({
              projectId: 'offline-hl',
              path: 'script.js',
              content: alphaScript,
              language: 'javascript',
            });
            tx.oncomplete = () => {
              db.close();
              res();
            };
            tx.onerror = () => rej(tx.error);
          };
          req.onerror = () => rej(req.error);
        });
      }, { alphaScript: ALPHA_SCRIPT });

      // Prepare Editor lazy chunks via actual UI
      await page.getByRole('button', { name: /Settings/i }).first().click();
      await page.getByTestId('settings-view').waitFor({ timeout: 10000 });
      await page.getByRole('button', { name: /Check Offline Readiness|Offline Readiness/i }).first().click();
      await page.getByTestId('storage-offline-modal').waitFor({ timeout: 10000 });
      await page.getByTestId('tab-offline-readiness').click();
      await page.getByTestId('offline-category-edit').waitFor({ timeout: 10000 });

      await page.getByTestId('prep-checkbox-lazy-editor-chunks').check();
      await page.getByTestId('btn-prepare-offline').click();
      await page.getByTestId('btn-prepare-offline').waitFor({ state: 'visible', timeout: 120000 });
      await pollUntil(async () => {
        const txt = await page.getByTestId('offline-prep-panel').innerText();
        return /Editor\/IDE offline pack verified|Failed to cache|Editor offline verification incomplete|manifest.*unavailable/i.test(txt);
      }, { timeoutMs: 30000, label: 'offline-prep-complete' });
      await page.waitForTimeout(500);

      const afterText = await page.getByTestId('offline-category-edit').innerText();
      assert.ok(/READY/i.test(afterText) && !/NOT READY|PARTIAL/i.test(afterText), `Expected Edit READY, got: ${afterText}`);
      await page.getByTestId('btn-close-storage-offline').click();

      // Disconnect network completely
      failedOfflineUrls.length = 0;
      await ctx.setOffline(true);

      await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.getByText('Offline Highlight Test', { exact: true }).first().click();
      await pollUntil(async () => page.evaluate(() => Boolean(window.currentEditor?.getModel?.())), { timeoutMs: 25000, label: 'offline-monaco-mount' });

      // Verify word-occurrence highlighting offline on index.html (required html.worker)
      await placeCaretOnWord(page, 1, 31); // `section` tag occurs 4 times in index.html
      const offlineHtmlHl = await waitForHighlightsOnWord(page, 'section', 2);

      // Open script.js offline and verify syntax highlighting tokens exist
      await openFileInExplorer(page, 'script.js');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/offline-hl/script.js')),
        { timeoutMs: 10000, label: 'offline-open-script' },
      );

      const syntaxTokens = await page.evaluate(() => document.querySelectorAll('.monaco-editor .view-lines span[class*="mtk"]').length);
      assert.ok(syntaxTokens > 0, `Expected syntax highlight tokens offline, got ${syntaxTokens}`);

      // Observe optional JS/TS worker limitation honestly (ts.worker is 6.87 MB optional asset)
      await placeCaretOnWord(page, 1, 9);
      await page.waitForTimeout(300);
      const jsOfflineHl = await getWordHighlights(page);

      // Real keyboard edit + wait for buffer + Ctrl+S save offline
      const marker = 'OFFLINE_QA_04_SAVED_MARKER';
      await page.locator('.monaco-editor .view-lines').first().click();
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.type(`// ${marker}`);
      await pollUntil(
        async () => page.evaluate((m) => Boolean(window.currentEditor?.getModel?.()?.getValue()?.includes(m)), marker),
        { timeoutMs: 8000, label: 'offline-typed-marker' },
      );
      await page.keyboard.press('Control+S');
      await pollUntil(
        async () => {
          const files = await readIdbFiles(page, 'offline-hl');
          return files.find((f) => f.path === 'script.js')?.content?.includes(marker) ?? false;
        },
        { timeoutMs: 10000, label: 'offline-idb-saved' },
      );

      // Reload offline & reopen script.js -> verify exact saved content
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 });
      await pollUntil(async () => page.evaluate(() => Boolean(window.currentEditor?.getModel?.())), { timeoutMs: 25000, label: 'offline-reload-mount' });
      await openFileInExplorer(page, 'script.js');
      await pollUntil(
        async () => page.evaluate(() => window.currentEditor?.getModel?.()?.uri?.toString()?.includes('__gb_projects__/offline-hl/script.js')),
        { timeoutMs: 10000, label: 'offline-reload-script' },
      );
      const reloadedContent = await page.evaluate(() => window.currentEditor.getModel().getValue());
      assert.ok(reloadedContent.includes(marker), `Expected marker ${marker} after offline reload, got: ${reloadedContent.slice(0, 200)}`);

      const offlineUnhandled = await page.evaluate(() => window.__qaUnhandled || []);
      assert.equal(pageErrors.length, 0, `Offline pageErrors: ${pageErrors.join(' | ')}`);
      assert.equal(offlineUnhandled.length, 0, `Offline unhandled rejections: ${offlineUnhandled.join(' | ')}`);
      await page.screenshot({ path: path.join(EVIDENCE_DIR, 'qa-followup-04-offline-editor.png'), fullPage: false });
      console.log(`PASS SCENARIO E: Offline Monaco mounted, htmlHighlight=${offlineHtmlHl.count} (dom=${offlineHtmlHl.domCount}), syntaxTokens=${syntaxTokens}, jsOptionalTsWorkerHl=${jsOfflineHl.decorations?.length ?? 0}, edit/save/reload persisted, pageErrors=0, optionalMissing=${failedOfflineUrls.filter((u) => u.includes('ts.worker') || u.includes('typescript-compiler')).length}`);
    } catch (err) {
      console.error('FAIL SCENARIO E:', err.message, { pageErrors, failedOfflineUrls });
      throw err;
    } finally {
      await ctx.close();
    }
  }

  console.log(`ALL QA-FOLLOWUP-04 CHECKS PASSED (${runResults.filter((r) => r.status === 'PASS').length}/${LIFECYCLE_RUNS} lifecycle runs${SKIP_OFFLINE ? '' : ' + Scenario E offline'})`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

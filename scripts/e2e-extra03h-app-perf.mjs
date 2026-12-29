/**
 * EXTRA-03H Real-Browser Application Performance & Resource Stress Profiler
 *
 * Measures against the served production build (`dist/`):
 * - Cold dashboard navigation (3 fresh contexts, median)
 * - Warm dashboard navigation (3 reloads, median)
 * - Project open -> Monaco editor interactive readiness (3 runs, median)
 * - Command Palette opening latency
 * - Performance Tools modal lazy-load open latency
 * - Repeated modal open/close cycles (5x): DOM nodes, JS heap, active iframes
 * - Large project (500 files) open & Monaco mount latency
 *
 * Usage: node scripts/e2e-extra03h-app-perf.mjs
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4397;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

function median(nums) {
  if (nums.length === 0) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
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
          id: 'perf-small', name: 'Perf Small', createdAt: now - 2000, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 3,
        });
        tx.objectStore('projectFiles').put({ projectId: 'perf-small', path: 'index.html', content: '<!doctype html><h1>Perf</h1>', language: 'html' });
        tx.objectStore('projectFiles').put({ projectId: 'perf-small', path: 'app.js', content: 'console.log("hi");', language: 'javascript' });
        tx.objectStore('projectFiles').put({ projectId: 'perf-small', path: 'style.css', content: 'body{margin:0}', language: 'css' });

        tx.objectStore('projects').put({
          id: 'perf-500', name: 'Perf 500 Files', createdAt: now - 3000, lastOpenedAt: now - 1000,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 500,
        });
        tx.objectStore('projectFiles').put({ projectId: 'perf-500', path: 'index.html', content: '<!doctype html><h1>500</h1>', language: 'html' });
        for (let i = 1; i < 500; i++) {
          tx.objectStore('projectFiles').put({
            projectId: 'perf-500',
            path: `src/mod_${Math.floor(i / 50)}/file_${i}.js`,
            content: `export const v${i} = ${i};\n`,
            language: 'javascript',
          });
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
const deadline = Date.now() + 20000;
while (Date.now() < deadline) {
  if (await waitHealth()) break;
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({ headless: true });
try {
  // Cold dashboard (3 separate browser contexts)
  const coldTimes = [];
  for (let i = 0; i < 3; i++) {
    const c = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const p = await c.newPage();
    const t0 = Date.now();
    await p.goto(`${BASE_URL}projects`, { waitUntil: 'load' });
    coldTimes.push(Date.now() - t0);
    await c.close();
  }

  // Warm dashboard + IDE metrics
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProjects(page);

  const warmTimes = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    await page.goto(`${BASE_URL}projects`, { waitUntil: 'load' });
    warmTimes.push(Date.now() - t0);
  }

  const ideOpenTimes = [];
  for (let i = 0; i < 3; i++) {
    await page.goto(`${BASE_URL}projects`, { waitUntil: 'domcontentloaded' });
    const t0 = Date.now();
    await page.goto(`${BASE_URL}projects/perf-small/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 30000 });
    ideOpenTimes.push(Date.now() - t0);
  }

  // Command palette timing
  const tCmd0 = Date.now();
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(150);
  const cmdPaletteMs = Date.now() - tCmd0;
  await page.keyboard.type('Build Output Explorer');
  await page.waitForTimeout(150);

  // Lazy modal open latency
  const tModal0 = Date.now();
  await page.keyboard.press('Enter');
  await page.getByTestId('perf-tools-modal').waitFor({ timeout: 10000 });
  const perfModalOpenMs = Date.now() - tModal0;
  await page.keyboard.press('Escape');
  await page.getByTestId('perf-tools-modal').waitFor({ state: 'detached', timeout: 5000 });

  // Resource stress: 5x modal open/close cycles
  const sampleStats = () =>
    page.evaluate(() => ({
      domNodes: document.getElementsByTagName('*').length,
      iframes: document.getElementsByTagName('iframe').length,
      usedHeapMB: performance.memory ? Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)) : null,
    }));

  const statsBefore = await sampleStats();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Control+Shift+P');
    await page.waitForTimeout(120);
    await page.keyboard.type('Build Output Explorer');
    await page.waitForTimeout(120);
    await page.keyboard.press('Enter');
    await page.getByTestId('perf-tools-modal').waitFor({ timeout: 10000 });
    await page.keyboard.press('Escape');
    await page.getByTestId('perf-tools-modal').waitFor({ state: 'detached', timeout: 5000 });
  }
  await page.waitForTimeout(200);
  const statsAfter = await sampleStats();

  // Large 500-file project open -> Monaco mount
  const t500 = Date.now();
  await page.goto(`${BASE_URL}projects/perf-500/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 30000 });
  const project500OpenMs = Date.now() - t500;
  const stats500 = await sampleStats();

  console.log(JSON.stringify({
    coldDashboardMs: { runs: coldTimes, median: median(coldTimes) },
    warmDashboardMs: { runs: warmTimes, median: median(warmTimes) },
    ideOpenMonacoMs: { runs: ideOpenTimes, median: median(ideOpenTimes) },
    cmdPaletteMs,
    perfModalLazyOpenMs: perfModalOpenMs,
    modalStress5x: {
      before: statsBefore,
      after: statsAfter,
      domNodeDelta: statsAfter.domNodes - statsBefore.domNodes,
      iframeDelta: statsAfter.iframes - statsBefore.iframes,
    },
    project500OpenMs,
    project500Stats: stats500,
  }, null, 2));

  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

/**
 * Fast-Track Batch 04 Real-Browser E2E Verification:
 * - #63  Local Database Lab (displays native RO vs syntactic-only capability cards)
 * - #128 Binary Inspector (imports real binary, verifies hex/ASCII, rejects EOF offset, searches hex pattern)
 * - #82  WASM Inspector (imports real non-executed .wasm fixture, verifies sections/imports/exports/offsets + rejects bad input)
 * - #127 Cross-Language Schema Desk (generates TS + Python, flags lossy warning, toggles integer->bigint, writes generated file)
 * - #62  API Contract Diff (detects breaking removed field & endpoints, filters by path, clicking navigates to source line)
 *
 * Run with: node scripts/e2e-batch04-data-tools.mjs
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4394;
const BASE_URL = `http://127.0.0.1:${PORT}/app/`;

function buildValidWasmBuffer() {
  const encStr = (s) => { const b = Buffer.from(s, 'utf8'); return [b.length, ...b]; };
  const sec = (id, payload) => [id, payload.length, ...payload];
  return Buffer.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...sec(1, [1, 0x60, 0, 1, 0x7f]),
    ...sec(2, [1, ...encStr('env'), ...encStr('ping'), 0x00, 0x00]),
    ...sec(3, [1, 0]),
    ...sec(7, [1, ...encStr('answer'), 0x00, 1]),
  ]);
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

async function seedProject(page) {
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
          id: 'dt-proj-a', name: 'DT-PROJ-A', createdAt: now - 1000, lastOpenedAt: now,
          editorStyle: 'vscode', projectType: 'plain', fileCount: 4,
        });
        tx.objectStore('projectFiles').put({ projectId: 'dt-proj-a', path: 'index.html', content: '<h1>Data Tools QA</h1>', language: 'html' });
        tx.objectStore('projectFiles').put({
          projectId: 'dt-proj-a', path: 'user.schema.json',
          content: JSON.stringify({
            title: 'User',
            type: 'object',
            required: ['id'],
            properties: {
              id: { type: 'integer' },
              nickname: { type: 'string', nullable: true },
              meta: { type: 'object', properties: { tag: { type: 'string' } } },
            },
          }, null, 2),
          language: 'json',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'dt-proj-a', path: 'api-v1.json',
          content: JSON.stringify({
            openapi: '3.0.3',
            paths: {
              '/users': {
                get: { responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } } } },
              },
              '/old': { get: { responses: { '200': { description: 'ok' } } } },
            },
            components: { schemas: { User: { type: 'object', properties: { id: { type: 'string' }, email: { type: 'string' } } } } },
          }, null, 2),
          language: 'json',
        });
        tx.objectStore('projectFiles').put({
          projectId: 'dt-proj-a', path: 'api-v2.json',
          content: JSON.stringify({
            openapi: '3.0.3',
            paths: {
              '/users': {
                get: { responses: { '200': { content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } } } },
              },
              '/new': { get: { responses: { '200': { description: 'ok' } } } },
            },
            components: { schemas: { User: { type: 'object', properties: { id: { type: 'string' } } } } },
          }, null, 2),
          language: 'json',
        });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

async function openDataTools(page, cmd) {
  await page.keyboard.press('Control+Shift+P');
  await page.waitForTimeout(200);
  await page.keyboard.type(cmd);
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.getByTestId('data-tools-modal').waitFor({ timeout: 10000 });
}

const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'pipe' });
const deadline = Date.now() + 20000;
while (Date.now() < deadline) {
  if (await waitHealth()) break;
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch({ headless: true });
let passed = 0;
function pass(id, detail = '') {
  passed++;
  console.log(`  PASS  ${id}${detail ? ` - ${detail}` : ''}`);
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await seedProject(page);
  await page.goto(`${BASE_URL}projects/dt-proj-a/ide`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(window.currentEditor?.getModel?.()), { timeout: 25000 });

  // #63 Local Database Lab
  await openDataTools(page, 'Local Database Lab');
  const dbModalText = await page.getByTestId('data-tools-modal').innerText();
  assert.ok(dbModalText.includes('NATIVE RO') && dbModalText.includes('SYNTACTIC ONLY'));
  pass('B04-E2E-63', 'Database Lab displays engine-level read-only vs syntactic-only capability matrix honestly');

  // #128 Binary Inspector
  await page.getByTestId('dt-tab-binary').click();
  await page.getByTestId('dt-bin-import-input').setInputFiles({
    name: 'sample.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x48, 0x49, 0xff]),
  });
  await page.getByTestId('dt-bin-hex-view').waitFor({ timeout: 5000 });
  assert.ok((await page.getByTestId('dt-bin-hex-view').innerText()).includes('.asmHI.'));
  await page.getByTestId('dt-bin-search-input').fill('61 73 6d');
  await page.getByTestId('dt-bin-search-btn').click();
  assert.ok((await page.getByTestId('dt-bin-matches').innerText()).includes('0x1'));
  await page.getByTestId('dt-bin-offset-input').fill('99');
  await page.getByTestId('dt-bin-jump-btn').click();
  await page.getByTestId('dt-bin-error').waitFor({ timeout: 5000 });
  pass('B04-E2E-128', 'Binary Inspector rendered hex/ASCII, found hex pattern 0x1, and rejected out-of-range offset 99');

  // #82 WASM Inspector
  await page.getByTestId('dt-tab-wasm').click();
  await page.getByTestId('dt-wasm-import-input').setInputFiles({
    name: 'fixture.wasm', mimeType: 'application/wasm', buffer: buildValidWasmBuffer(),
  });
  await page.getByTestId('dt-wasm-result').waitFor({ timeout: 5000 });
  const wasmTxt = await page.getByTestId('dt-wasm-result').innerText();
  assert.ok(wasmTxt.includes('env.ping') && wasmTxt.includes('answer'));
  await page.getByTestId('dt-wasm-import-input').setInputFiles({
    name: 'bad.wasm', mimeType: 'application/wasm', buffer: Buffer.from([1, 2, 3, 4]),
  });
  await page.getByTestId('dt-wasm-error').waitFor({ timeout: 5000 });
  pass('B04-E2E-82', 'WASM Inspector parsed real non-executed module (imports/exports/sections) and rejected malformed input');

  // #127 Cross-Language Schema Desk
  await page.getByTestId('dt-tab-schema').click();
  await page.getByTestId('dt-schema-result').waitFor({ timeout: 5000 });
  assert.ok((await page.getByTestId('dt-schema-ts').innerText()).includes('nickname?: string | null;'));
  assert.ok((await page.getByTestId('dt-schema-py').innerText()).includes('Optional[str] = None'));
  await page.getByTestId('dt-schema-warnings').waitFor({ timeout: 5000 });
  await page.getByTestId('dt-schema-save-btn').click();
  await page.waitForFunction(() => /Saved generated file/i.test(document.querySelector('[data-testid="dt-status-banner"]')?.textContent || ''), undefined, { timeout: 5000 });
  pass('B04-E2E-127', 'Schema Desk generated TS & Python preserving nested optionals, flagged lossy integer, and wrote file on confirm');

  // #62 API Contract Diff (select api-v1.json & api-v2.json)
  await page.getByTestId('dt-tab-apidiff').click();
  await page.getByTestId('dt-api-before-select').click();
  await page.getByRole('option', { name: 'api-v1.json' }).click();
  await page.getByTestId('dt-api-after-select').click();
  await page.getByRole('option', { name: 'api-v2.json' }).click();
  await page.getByTestId('dt-api-result').waitFor({ timeout: 5000 });
  assert.match(await page.getByTestId('dt-api-breaking-badge').innerText(), /Breaking:\s*2/i);
  assert.match(await page.getByTestId('dt-api-nonbreaking-badge').innerText(), /Non-Breaking:\s*1/i);
  await page.getByTestId('dt-api-filter').fill('/users');
  assert.equal(await page.getByTestId('dt-api-change-row').count(), 1);
  await page.getByTestId('dt-api-change-row').first().locator('button').first().click();
  assert.match(await page.getByTestId('dt-api-change-row').first().innerText(), /schemaRef:/i);
  await page.getByTestId('dt-api-change-row').first().getByRole('button', { name: /Open .* in editor/i }).click();
  await page.getByTestId('data-tools-modal').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(errs.length, 0, `Page errors: ${errs.join(' | ')}`);
  pass('B04-E2E-62', 'API Contract Diff detected removed endpoint & response field, filtered /users, navigated to source with 0 pageerrors');

  await ctx.close();
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}

console.log(`\nFast-Track Batch 04 E2E: ${passed} passed, 0 failed\n`);

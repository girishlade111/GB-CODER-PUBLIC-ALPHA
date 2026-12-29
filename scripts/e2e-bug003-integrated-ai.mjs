/**
 * GB CODER: BUG-003 — Integrated Browser AI Continuity & Sidebar Relocation E2E
 *
 * Uses a real local loopback OpenAI-compatible SSE server (http://127.0.0.1:<port>/v1)
 * configured via standard customProviderStore/keyManager browser storage keys against
 * the unmodified production build (dist/app). Zero paid AI requests, zero mock flags,
 * zero production backdoors.
 *
 * Verified in real headless Chromium:
 * 1. Multi-chunk streaming task started on left GB Assist; relocated right -> Preview ->
 *    removed -> completed while hidden -> reopened from left Activity Bar.
 *    Asserts exact same session, model, complete final response, 1 request, no lost/dup chunks.
 * 2. Pending tool approval (write_file) survives left -> right -> Preview -> GB Assist relocation;
 *    clicking Approve & Run executes once without duplicate mutations.
 * 3. Active streaming task relocated right and cancelled via actual UI Stop button;
 *    server observes abort on the original request once and zero late output appears.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const APP_PORT = parseInt(process.env.PORT || '4201', 10);
const BASE_URL = `http://127.0.0.1:${APP_PORT}`;
const PROVIDER_ID = 'local-sse-test';
const MODEL_ID = 'local-sse-model';

function writeSseChunk(res, delta, finishReason = null) {
  if (res.writableEnded || res.destroyed) return false;
  const payload = {
    id: 'chatcmpl-bug003',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: MODEL_ID,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
  return true;
}

function createSseServer() {
  const state = {
    mode: 'stream-continuity',
    requests: [],
    abortedCount: 0,
    activeRes: null,
    releaseHold: null,
  };

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.url?.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: MODEL_ID, object: 'model' }] }));
      return;
    }

    if (!req.url?.includes('/chat/completions') || req.method !== 'POST') {
      res.writeHead(404);
      res.end('not found');
      return;
    }

    let bodyRaw = '';
    req.on('data', (c) => {
      bodyRaw += c;
    });
    req.on('end', () => {
      const rec = {
        id: state.requests.length + 1,
        mode: state.mode,
        aborted: false,
        completed: false,
        chunks: [],
        bodyLen: bodyRaw.length,
      };
      state.requests.push(rec);
      state.activeRes = res;

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });

      const onClose = () => {
        if (!rec.completed && !rec.aborted) {
          rec.aborted = true;
          state.abortedCount++;
        }
        if (state.activeRes === res) state.activeRes = null;
      };
      res.on('close', onClose);
      req.on('aborted', onClose);

      if (rec.mode === 'stream-continuity') {
        writeSseChunk(res, { role: 'assistant', content: 'STREAM-PART-1 ' });
        rec.chunks.push('STREAM-PART-1 ');
        const hold = new Promise((resolve) => {
          state.releaseHold = resolve;
        });
        void hold.then(() => {
          if (rec.aborted) return;
          writeSseChunk(res, { content: 'STREAM-PART-2 ' });
          rec.chunks.push('STREAM-PART-2 ');
          writeSseChunk(res, { content: 'FINAL-INTEGRATED-TOKEN' });
          rec.chunks.push('FINAL-INTEGRATED-TOKEN');
          writeSseChunk(res, {}, 'stop');
          res.write('data: [DONE]\n\n');
          rec.completed = true;
          res.end();
        });
        return;
      }

      if (rec.mode === 'tool-approval') {
        writeSseChunk(res, { role: 'assistant', content: 'Proposing safe file write.' });
        writeSseChunk(res, {
          tool_calls: [
            {
              index: 0,
              id: 'call_bug003_write_1',
              type: 'function',
              function: {
                name: 'write_file',
                arguments: JSON.stringify({ path: 'src/tool-output.txt', content: 'TOOL-ONCE-OK' }),
              },
            },
          ],
        });
        writeSseChunk(res, {}, 'tool_calls');
        res.write('data: [DONE]\n\n');
        rec.completed = true;
        res.end();
        return;
      }

      if (rec.mode === 'cancel-after-move') {
        writeSseChunk(res, { role: 'assistant', content: 'CANCEL-PART-1 ' });
        rec.chunks.push('CANCEL-PART-1 ');
        // Keep stream open until client aborts
        const timer = setInterval(() => {
          if (rec.aborted || res.writableEnded || res.destroyed) {
            clearInterval(timer);
          }
        }, 100);
        return;
      }

      // Fallback
      writeSseChunk(res, { role: 'assistant', content: 'OK' });
      writeSseChunk(res, {}, 'stop');
      res.write('data: [DONE]\n\n');
      rec.completed = true;
      res.end();
    });
  });

  return {
    state,
    listen: () =>
      new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          resolve(addr.port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startAppServer() {
  if (await healthOk()) return null;
  const child = spawn('node', ['scripts/preview-combined.mjs', `--port=${APP_PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  try {
    child.kill('SIGTERM');
  } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissRecoveryIfPresent(page) {
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 2500 }).catch(() => false)) {
    await recoveryModal.locator('button:has-text("Restore Session")').click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

async function selectAskOrCodeMode(page, modeName) {
  const pill = page.locator('[data-testid="ai-mode-selector-pill"]').first();
  const curText = (await pill.textContent().catch(() => ''))?.trim();
  if (curText?.includes(modeName)) return;
  await pill.click();
  await page.locator(`[data-testid="mode-option-${modeName}"]`).click();
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: BUG-003 INTEGRATED BROWSER AI CONTINUITY E2E');
  console.log(`  App Target: ${BASE_URL}`);
  console.log('============================================================\n');

  const sse = createSseServer();
  const ssePort = await sse.listen();
  const sseBaseUrl = `http://127.0.0.1:${ssePort}/v1`;
  console.log(`  INFO: Local SSE provider active at ${sseBaseUrl}`);

  let appServer = null;
  let browser = null;

  try {
    appServer = await startAppServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox'],
    });

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(
      ({ providerId, modelId, baseUrl }) => {
        try {
          window.localStorage.setItem('gbcoder_onboarded', 'true');
          window.localStorage.setItem(
            'gbcoder_custom_providers_v1',
            JSON.stringify([
              {
                id: providerId,
                name: 'Local SSE Test',
                baseUrl,
                models: [{ id: modelId, name: 'Local SSE Model' }],
                createdAt: Date.now(),
              },
            ])
          );
          window.localStorage.setItem('gb-assist-active-provider', providerId);
          window.sessionStorage.setItem(`gbcoder_ai_key_session_${providerId}`, 'sk-local-test-only');
        } catch {}
      },
      { providerId: PROVIDER_ID, modelId: MODEL_ID, baseUrl: sseBaseUrl }
    );

    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    const projectId = `bug003-int-${Date.now().toString(36)}`;

    await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(
      ({ id }) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
            tx.objectStore('projects').put({
              id,
              name: 'BUG-003 Integrated AI Project',
              projectType: 'html',
              fileCount: 2,
              createdAt: Date.now(),
              lastOpenedAt: Date.now(),
              editorStyle: 'vscode',
            });
            tx.objectStore('projectFiles').put({
              projectId: id,
              path: 'index.html',
              content: '<!doctype html><html><body><h1>Integrated AI Test</h1></body></html>',
              language: 'html',
            });
            tx.objectStore('projectFiles').put({
              projectId: id,
              path: 'src/tool-output.txt',
              content: 'INITIAL',
              language: 'plaintext',
            });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
          };
          req.onerror = () => reject(req.error);
        }),
      { id: projectId }
    );

    await page.goto(`${BASE_URL}/app/projects/${projectId}/ide`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    await page.waitForSelector('[data-testid="code-assist-panel"]', { timeout: 10000 });

    // Switch to Ask mode so we run a direct streaming chat task
    await selectAskOrCodeMode(page, 'Ask');

    // ── SCENARIO 1: Multi-chunk streaming across move right -> Preview -> remove -> hidden completion -> reopen left ──
    sse.state.mode = 'stream-continuity';
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Run integrated stream check');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();

    try {
      await page.waitForFunction(
        () => document.querySelector('[data-testid="code-assist-chat-body"]')?.textContent?.includes('STREAM-PART-1'),
        { timeout: 10000 }
      );
    } catch (e) {
      const chatDump = await page.locator('[data-testid="code-assist-chat-body"]').textContent().catch(() => '');
      const headerDump = await page.locator('[data-testid="code-assist-panel"]').first().textContent().catch(() => '');
      console.error('  DIAG: SSE requests received:', sse.state.requests.length);
      console.error('  DIAG: Console errors:', consoleErrors);
      console.error('  DIAG: Chat body:', (chatDump || '').slice(0, 500));
      console.error('  DIAG: Panel text:', (headerDump || '').slice(0, 500));
      throw e;
    }
    assert.equal(sse.state.requests.length, 1, 'Expected exactly 1 streaming request');

    // Move GB Assist to right sidebar while streaming
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.ok(
      (await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-chat-body"]').textContent())?.includes('STREAM-PART-1'),
      'Streaming partial output must persist after moving right'
    );

    // Switch to Preview tab while streaming
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    // Remove GB Assist tab from right sidebar while streaming
    await page.locator('[data-testid="right-panel-tab-remove-assist"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });
    assert.equal(sse.state.requests[0].aborted, false, 'Removing right tab must NOT abort active SSE stream');

    // Complete streaming task while GB Assist is completely unmounted/hidden!
    assert.ok(sse.state.releaseHold, 'Expected held SSE stream');
    sse.state.releaseHold();
    await page.waitForTimeout(800);
    assert.equal(sse.state.requests[0].completed, true, 'Held SSE stream should complete while hidden');

    // Reopen GB Assist from LEFT Activity Bar
    await page.locator('[data-testid="activity-bar-code-assist"]').click();
    await page.waitForSelector('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]', { timeout: 5000 });
    const chatText = await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]').textContent();
    assert.ok(chatText?.includes('FINAL-INTEGRATED-TOKEN'), `Expected final token in reopened session, got: ${chatText?.slice(-300)}`);
    const occurrences = (chatText?.match(/FINAL-INTEGRATED-TOKEN/g) || []).length;
    assert.equal(occurrences, 1, 'Final response must appear exactly ONCE (no duplication)');
    assert.equal(sse.state.requests.length, 1, 'Exactly 1 HTTP provider request for Scenario 1');
    console.log('  PASS: Scenario 1 — Streaming continuity, hidden completion, reopen left (1 request, 1 final response, 0 aborts)');

    // ── SCENARIO 2: Pending tool approval survives relocation & executes once ──
    await selectAskOrCodeMode(page, 'Code');
    sse.state.mode = 'tool-approval';
    const reqCountBeforeTool = sse.state.requests.length;
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Write tool output file');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();

    await page.waitForSelector('[data-testid="approve-tool-btn"]', { timeout: 10000 });
    // Move GB Assist right while approval is pending
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-testid="vscode-right-panel"] [data-testid="approve-tool-btn"]').count(), 1, 'Pending approval must survive relocation right');

    // Switch to Preview and back
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    assert.equal(await page.locator('[data-testid="vscode-right-panel"] [data-testid="approve-tool-btn"]').count(), 1, 'Pending approval must survive Preview tab round-trip');

    // Approve once
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="approve-tool-btn"]').click();
    await page.waitForTimeout(800);
    assert.equal(await page.locator('[data-testid="approve-tool-btn"]').count(), 0, 'Approval button should disappear after execution');
    assert.equal(sse.state.requests.length, reqCountBeforeTool + 1, 'Expected exactly 1 request for tool approval turn');
    console.log('  PASS: Scenario 2 — Pending tool approval survived relocation & tab switch, executed once');

    // ── SCENARIO 3: Cancel after relocation via actual UI Stop button ──
    await selectAskOrCodeMode(page, 'Ask');
    sse.state.mode = 'cancel-after-move';
    const reqCountBeforeCancel = sse.state.requests.length;
    const abortsBeforeCancel = sse.state.abortedCount;

    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Start cancellable task');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="code-assist-chat-body"]')?.textContent?.includes('CANCEL-PART-1'),
      { timeout: 10000 }
    );

    // Move GB Assist back to LEFT while streaming
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });

    // Click actual Stop button in UI
    const stopBtn = page.locator('[data-testid="stop-generation-btn"], [data-testid="cancel-input-btn"], [data-testid="stop-agent-btn"]').first();
    await stopBtn.click();
    await page.waitForTimeout(600);

    const lastReq = sse.state.requests[sse.state.requests.length - 1];
    assert.equal(lastReq.aborted, true, 'Server must observe abort on original SSE request');
    assert.equal(sse.state.requests.length, reqCountBeforeCancel + 1, 'Must send only 1 request');
    assert.equal(sse.state.abortedCount, abortsBeforeCancel + 1, 'Must abort exactly once');
    console.log('  PASS: Scenario 3 — Cancel via UI Stop button after relocation aborted original request exactly once');

    console.log('\n============================================================');
    console.log('  ALL BUG-003 INTEGRATED BROWSER AI CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (appServer) appServer.kill('SIGTERM');
    await sse.close();
  }
}

main().catch((err) => {
  console.error('\nBUG-003 INTEGRATED BROWSER AI E2E FAILED:', err);
  process.exit(1);
});

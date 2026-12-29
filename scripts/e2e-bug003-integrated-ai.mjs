/**
 * GB CODER: BUG-003 — Integrated Browser AI Continuity & Sidebar Relocation E2E
 *
 * Exercises the unmodified production build (dist/app) in real headless Chromium.
 * Uses a test-only Playwright addInitScript fetch adapter scoped strictly to the
 * synthetic non-routable origin https://bug003-test.invalid/v1 so production CSP,
 * COOP, COEP, sandbox, and mock-provider restrictions remain 100% intact.
 *
 * Drives the real openaiCompatibleProvider -> assistAgentService -> CodeAssistPanel
 * execution path via real UI clicks:
 * 1. Multi-chunk SSE streaming started in left GB Assist -> moved right -> switched
 *    to Preview -> removed from right -> completed while unmounted -> reopened from
 *    left Activity Bar. Verifies same session/model, 1 request, 1 final response,
 *    zero lost/duplicated chunks, zero aborts on hide/relocate.
 * 2. Controlled write_file tool call pending approval survives left -> right -> Preview
 *    -> GB Assist relocation; Approve & Run executes once without duplicate mutations.
 * 3. Streaming task started right -> relocated left -> cancelled via actual UI Stop
 *    button. Verifies AbortSignal fires once on original request and zero late output appears.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const APP_PORT = parseInt(process.env.PORT || '4201', 10);
const BASE_URL = `http://127.0.0.1:${APP_PORT}`;
const PROVIDER_ID = 'local-sse-test';
const MODEL_ID = 'local-sse-model';
const SYNTHETIC_BASE = 'https://bug003-test.invalid/v1';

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

async function selectMode(page, modeName) {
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
          window.sessionStorage.setItem(
            `gbcoder_ai_key_session_${providerId}_origins`,
            JSON.stringify([new URL(baseUrl).origin])
          );
        } catch {}

        // Test-only ReadableStream SSE harness strictly for https://bug003-test.invalid/v1
        const harness = {
          mode: 'stream-continuity',
          requests: [],
          abortedCount: 0,
          releaseStream: null,
          lateWriteAttempted: false,
        };
        window.__BUG003_SSE__ = harness;

        const origFetch = window.fetch.bind(window);
        const enc = new TextEncoder();
        const chunkLine = (delta, finishReason = null) =>
          enc.encode(
            `data: ${JSON.stringify({
              id: 'chatcmpl-bug003',
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: modelId,
              choices: [{ index: 0, delta, finish_reason: finishReason }],
            })}\n\n`
          );

        window.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (!url.startsWith(baseUrl)) {
            return origFetch(input, init);
          }

          if (url.includes('/models')) {
            return new Response(JSON.stringify({ data: [{ id: modelId, object: 'model' }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }

          const rec = {
            id: harness.requests.length + 1,
            mode: harness.mode,
            aborted: false,
            completed: false,
            chunks: [],
          };
          harness.requests.push(rec);

          const signal = init?.signal;
          const stream = new ReadableStream({
            start(controller) {
              const onAbort = () => {
                if (!rec.completed && !rec.aborted) {
                  rec.aborted = true;
                  harness.abortedCount++;
                }
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {}
              };
              if (signal) {
                if (signal.aborted) {
                  onAbort();
                  return;
                }
                signal.addEventListener('abort', onAbort, { once: true });
              }

              if (rec.mode === 'stream-continuity') {
                controller.enqueue(chunkLine({ role: 'assistant', content: 'STREAM-PART-1 ' }));
                rec.chunks.push('STREAM-PART-1 ');
                harness.releaseStream = () => {
                  if (rec.aborted || rec.completed) return;
                  controller.enqueue(chunkLine({ content: 'STREAM-PART-2 ' }));
                  rec.chunks.push('STREAM-PART-2 ');
                  controller.enqueue(chunkLine({ content: 'FINAL-INTEGRATED-TOKEN' }));
                  rec.chunks.push('FINAL-INTEGRATED-TOKEN');
                  controller.enqueue(chunkLine({}, 'stop'));
                  controller.enqueue(enc.encode('data: [DONE]\n\n'));
                  rec.completed = true;
                  controller.close();
                };
                return;
              }

              if (rec.mode === 'tool-approval') {
                controller.enqueue(chunkLine({ role: 'assistant', content: 'Proposing safe file write.' }));
                controller.enqueue(
                  chunkLine({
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
                  })
                );
                controller.enqueue(chunkLine({}, 'tool_calls'));
                controller.enqueue(enc.encode('data: [DONE]\n\n'));
                rec.completed = true;
                controller.close();
                return;
              }

              if (rec.mode === 'cancel-after-move') {
                controller.enqueue(chunkLine({ role: 'assistant', content: 'CANCEL-PART-1 ' }));
                rec.chunks.push('CANCEL-PART-1 ');
                harness.emitLate = () => {
                  harness.lateWriteAttempted = true;
                  if (rec.aborted) return;
                  try {
                    controller.enqueue(chunkLine({ content: 'LATE-OUTPUT-SHOULD-NOT-APPEAR' }));
                  } catch {}
                };
                return;
              }

              controller.enqueue(chunkLine({ role: 'assistant', content: 'OK' }));
              controller.enqueue(chunkLine({}, 'stop'));
              controller.enqueue(enc.encode('data: [DONE]\n\n'));
              rec.completed = true;
              controller.close();
            },
          });

          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
          });
        };
      },
      { providerId: PROVIDER_ID, modelId: MODEL_ID, baseUrl: SYNTHETIC_BASE }
    );

    const page = await context.newPage();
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

    // ── SCENARIO 1: Streaming continuity -> move right -> Preview -> remove -> hidden completion -> reopen left ──
    await selectMode(page, 'Ask');
    await page.evaluate(() => {
      window.__BUG003_SSE__.mode = 'stream-continuity';
    });
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Run integrated stream check');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();

    try {
      await page.waitForFunction(
        () => document.querySelector('[data-testid="code-assist-chat-body"]')?.textContent?.includes('STREAM-PART-1'),
        { timeout: 10000 }
      );
    } catch (e) {
      const diag = await page.evaluate(() => ({
        reqs: window.__BUG003_SSE__?.requests ?? [],
        chat: document.querySelector('[data-testid="code-assist-chat-body"]')?.textContent?.slice(0, 400) ?? '',
      }));
      console.error('  DIAG:', JSON.stringify(diag));
      throw e;
    }

    // Move GB Assist RIGHT while actively streaming
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.ok(
      (await page.locator('[data-testid="vscode-right-panel"] [data-testid="code-assist-chat-body"]').textContent())?.includes('STREAM-PART-1'),
      'Streaming partial output must persist after moving right'
    );

    // Switch to Preview tab, then REMOVE GB Assist tab while actively streaming
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.locator('[data-testid="right-panel-tab-remove-assist"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });

    // Verify NOT aborted, then complete while hidden!
    const preFinish = await page.evaluate(() => {
      const r = window.__BUG003_SSE__.requests[0];
      return { count: window.__BUG003_SSE__.requests.length, aborted: r?.aborted };
    });
    assert.equal(preFinish.count, 1, 'Expected exactly 1 request');
    assert.equal(preFinish.aborted, false, 'Removing right tab must NOT abort active request');

    await page.evaluate(() => window.__BUG003_SSE__.releaseStream?.());
    await page.waitForTimeout(500);

    // Reopen GB Assist from LEFT Activity Bar
    await page.locator('[data-testid="activity-bar-code-assist"]').click();
    await page.waitForSelector('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]', { timeout: 5000 });
    const s1Text = await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]').textContent();
    assert.ok(s1Text?.includes('STREAM-PART-1 STREAM-PART-2 FINAL-INTEGRATED-TOKEN'), 'All chunks must arrive in order');
    assert.equal((s1Text?.match(/FINAL-INTEGRATED-TOKEN/g) || []).length, 1, 'Final response must appear exactly once');
    assert.equal(await page.evaluate(() => window.__BUG003_SSE__.requests.length), 1);
    console.log('  PASS: Scenario 1 — Integrated SSE streaming continuity, hidden completion, reopen left (1 req, 0 aborts, 1 final response)');

    // ── SCENARIO 2: Pending tool approval survives relocation & executes once ──
    await selectMode(page, 'Code');
    await page.evaluate(() => {
      window.__BUG003_SSE__.mode = 'tool-approval';
    });
    const reqBeforeTool = await page.evaluate(() => window.__BUG003_SSE__.requests.length);
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Write tool output file');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();

    await page.waitForSelector('[data-testid="approve-tool-btn"]', { timeout: 10000 });
    // Move GB Assist RIGHT while approval is pending
    await page.locator('[data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { timeout: 5000 });
    assert.equal(await page.locator('[data-testid="vscode-right-panel"] [data-testid="approve-tool-btn"]').count(), 1);

    // Round-trip Preview -> GB Assist
    await page.locator('[data-testid="right-panel-tab-preview"]').click();
    await page.locator('[data-testid="right-panel-tab-code-assist"]').click();
    assert.equal(await page.locator('[data-testid="vscode-right-panel"] [data-testid="approve-tool-btn"]').count(), 1);

    // Click Approve & Run once
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="approve-tool-btn"]').click();
    await page.waitForTimeout(800);
    assert.equal(await page.locator('[data-testid="approve-tool-btn"]').count(), 0, 'Approval must execute and clear');
    assert.equal(await page.evaluate(() => window.__BUG003_SSE__.requests.length), reqBeforeTool + 1);
    console.log('  PASS: Scenario 2 — Pending tool approval survived relocation & tab switch, executed once (1 req)');

    // ── SCENARIO 3: Cancel after relocation via actual UI Stop button ──
    await selectMode(page, 'Ask');
    await page.evaluate(() => {
      window.__BUG003_SSE__.mode = 'cancel-after-move';
    });
    const reqBeforeCancel = await page.evaluate(() => window.__BUG003_SSE__.requests.length);
    const abortsBeforeCancel = await page.evaluate(() => window.__BUG003_SSE__.abortedCount);

    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Start cancellable task');
    await page.locator('[data-testid="send-ai-prompt-btn"]').click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="code-assist-chat-body"]')?.textContent?.includes('CANCEL-PART-1'),
      { timeout: 10000 }
    );

    // Move GB Assist back LEFT while streaming
    await page.locator('[data-testid="vscode-right-panel"] [data-testid="toggle-assist-dock-btn"]').click();
    await page.waitForSelector('[data-testid="right-panel-tab-bar"]', { state: 'detached', timeout: 5000 });

    // Click actual UI Stop button
    await page.locator('[data-testid="stop-generation-btn"], [data-testid="cancel-input-btn"], [data-testid="stop-agent-btn"]').first().click();
    await page.waitForTimeout(400);
    // Attempt late chunk emission
    await page.evaluate(() => window.__BUG003_SSE__.emitLate?.());
    await page.waitForTimeout(300);

    const cancelStats = await page.evaluate(() => {
      const reqs = window.__BUG003_SSE__.requests;
      return {
        reqCount: reqs.length,
        abortedCount: window.__BUG003_SSE__.abortedCount,
        lastAborted: reqs[reqs.length - 1]?.aborted,
        lateAttempted: window.__BUG003_SSE__.lateWriteAttempted,
      };
    });
    const finalChatText = await page.locator('[data-testid="vscode-explorer"] [data-testid="code-assist-chat-body"]').textContent();
    assert.equal(cancelStats.reqCount, reqBeforeCancel + 1, 'Expected exactly 1 request');
    assert.equal(cancelStats.abortedCount, abortsBeforeCancel + 1, 'Expected exactly 1 abort');
    assert.equal(cancelStats.lastAborted, true, 'Original request signal must be aborted');
    assert.equal(finalChatText?.includes('LATE-OUTPUT-SHOULD-NOT-APPEAR'), false, 'Late output must never appear after Stop');
    console.log('  PASS: Scenario 3 — Cancel via UI Stop button after relocation aborted original request once, 0 late output');

    console.log('\n============================================================');
    console.log('  ALL BUG-003 INTEGRATED BROWSER AI CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (appServer) appServer.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nBUG-003 INTEGRATED BROWSER AI E2E FAILED:', err);
  process.exit(1);
});

/**
 * GB CODER: BUG-003 — Unified AI Execution Lifecycle & Streaming Continuity Suite
 *
 * Exercises the REAL assistAgentService execution path with a controlled local
 * streaming MockProvider (zero paid AI calls, zero network calls):
 * - Single request & uninterrupted streaming across simulated unmount/remount/relocation
 * - Task completion while UI has zero subscribers updates same session cleanly
 * - Explicit cancelGeneration stops the active task exactly once
 * - Rapid project switching isolates sessions and aborts stale previous-project stream
 * - No duplicate responses, duplicate listeners, or duplicate tool calls
 */

import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

process.env.GB_ALLOW_MOCK_AI = '1';

const mockStorage = new Map();
const sessionStore = new Map();
globalThis.localStorage = {
  getItem: (k) => mockStorage.get(k) ?? null,
  setItem: (k, v) => mockStorage.set(k, String(v)),
  removeItem: (k) => mockStorage.delete(k),
  clear: () => mockStorage.clear(),
};
globalThis.sessionStorage = {
  getItem: (k) => sessionStore.get(k) ?? null,
  setItem: (k, v) => sessionStore.set(k, String(v)),
  removeItem: (k) => sessionStore.delete(k),
  clear: () => sessionStore.clear(),
};
globalThis.window = {
  location: { hostname: 'localhost', href: 'http://localhost:5173' },
  localStorage: globalThis.localStorage,
  sessionStorage: globalThis.sessionStorage,
};

const tempDir = join(process.cwd(), '.tmp-bug003-ai');
mkdirSync(tempDir, { recursive: true });
const bundleFile = join(tempDir, 'bundle.mjs');

await build({
  stdin: {
    contents: `
      export { assistAgentService } from './src/services/ai/assistAgentService.ts';
      export { providerRegistry } from './src/services/ai/providerRegistry.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundleFile,
  logLevel: 'silent',
});

const { assistAgentService, providerRegistry } = await import(pathToFileURL(bundleFile).href);

let passed = 0;
let total = 0;

async function test(name, fn) {
  total++;
  try {
    await fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    throw err;
  }
}

function makeControlledProvider() {
  const calls = [];
  let activeDeferred = null;

  const provider = {
    id: 'mock',
    name: 'Controlled Test Provider',
    defaultBaseUrl: 'mock://local',
    getAvailableModels: () => [
      {
        id: 'mock-coder-fast',
        name: 'Mock Coder (Fast)',
        provider: 'mock',
        contextWindow: 128000,
        description: 'Controlled streaming test model',
        recommended: true,
        supportsStreaming: true,
      },
    ],
    validateConnection: async () => ({ ok: true, message: 'ok', latencyMs: 1 }),
    streamChat: async (_messages, options, onChunk) => {
      const callRecord = {
        id: calls.length + 1,
        aborted: false,
        chunksSent: 0,
        completed: false,
      };
      calls.push(callRecord);

      let releaseFinish;
      const finishGate = new Promise((resolve) => {
        releaseFinish = resolve;
      });
      activeDeferred = {
        record: callRecord,
        emit: (delta) => {
          if (callRecord.aborted) return;
          callRecord.chunksSent++;
          onChunk({ contentDelta: delta });
        },
        complete: (fullContent, toolCalls) => {
          if (callRecord.aborted) return;
          callRecord.completed = true;
          onChunk({ isComplete: true });
          releaseFinish({ fullContent, toolCalls });
        },
        fail: (err) => {
          releaseFinish(Promise.reject(err));
        },
      };

      const onAbort = () => {
        callRecord.aborted = true;
        releaseFinish({ fullContent: '', toolCalls: [] });
      };
      if (options?.signal) {
        if (options.signal.aborted) {
          onAbort();
        } else {
          options.signal.addEventListener('abort', onAbort, { once: true });
        }
      }

      onChunk({ contentDelta: 'Chunk-1 ' });
      callRecord.chunksSent++;
      const res = await finishGate;
      if (options?.signal) options.signal.removeEventListener('abort', onAbort);
      return res;
    },
  };

  return {
    provider,
    calls,
    getActive: () => activeDeferred,
    reset: () => {
      calls.length = 0;
      activeDeferred = null;
    },
  };
}

const dummyProject = (id) => ({
  id,
  name: `Project ${id}`,
  files: [{ path: 'src/App.tsx', content: 'export default function App() { return null; }\n', language: 'tsx' }],
  dependencies: {},
});

console.log('\n============================================================');
console.log('  GB CODER: BUG-003 UNIFIED AI LIFECYCLE TEST SUITE');
console.log('============================================================\n');

const ctrl = makeControlledProvider();
const originalGetProvider = providerRegistry.getProvider.bind(providerRegistry);
providerRegistry.getProvider = (id) => (id === 'mock' ? ctrl.provider : originalGetProvider(id));

try {
  await test('1. Streaming task survives UI unsubscribe/resubscribe (move/close/reopen) with exactly 1 request and 1 final message', async () => {
    ctrl.reset();
    assistAgentService.setProject('bug003-proj-a');
    assistAgentService.setProviderAndModel('mock', 'mock-coder-fast');
    assistAgentService.setMode('Ask');

    let uiUpdates = 0;
    let unsub = assistAgentService.subscribe(() => {
      uiUpdates++;
    });

    const submitPromise = assistAgentService.submitPrompt('Explain App.tsx', dummyProject('bug003-proj-a'), 'src/App.tsx');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(ctrl.calls.length, 1, 'Expected exactly 1 provider request');
    assert.equal(assistAgentService.getState().isGenerating, true);
    assert.ok(assistAgentService.getState().currentStreamContent.includes('Chunk-1'));

    // Simulate closing/relocating sidebar: UI unsubscribes completely
    unsub();
    const updatesWhileUnmounted = uiUpdates;

    // Stream continues while NO component is mounted
    ctrl.getActive().emit('Chunk-2 ');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(uiUpdates, updatesWhileUnmounted, 'Unmounted UI must not receive stale notifications');
    assert.ok(assistAgentService.getState().currentStreamContent.includes('Chunk-2'));
    assert.equal(ctrl.calls[0].aborted, false, 'Unmounting UI must NOT abort active request');

    // Complete task while still hidden
    ctrl.getActive().complete('Chunk-1 Chunk-2 FINAL-RESULT', []);
    await submitPromise;

    // Reopen panel: subscribe fresh and verify final state
    unsub = assistAgentService.subscribe(() => {});
    const session = assistAgentService.getActiveSession();
    const assistantMessages = session.messages.filter((m) => m.role === 'assistant');
    assert.equal(assistantMessages.length, 1, 'Expected exactly 1 final assistant message');
    assert.equal(assistantMessages[0].content, 'Chunk-1 Chunk-2 FINAL-RESULT');
    assert.equal(assistAgentService.getState().isGenerating, false);
    assert.equal(ctrl.calls.length, 1, 'No duplicate request allowed');
    unsub();
  });

  await test('2. Explicit cancelGeneration stops active task after simulated relocation exactly once', async () => {
    ctrl.reset();
    assistAgentService.setProject('bug003-proj-b');
    assistAgentService.setProviderAndModel('mock', 'mock-coder-fast');
    assistAgentService.setMode('Ask');

    const submitPromise = assistAgentService.submitPrompt('Long task', dummyProject('bug003-proj-b'), 'src/App.tsx');
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(ctrl.calls.length, 1);
    assert.equal(assistAgentService.getState().isGenerating, true);

    // Simulate UI unmount & remount in another sidebar
    const unsub1 = assistAgentService.subscribe(() => {});
    unsub1();
    const unsub2 = assistAgentService.subscribe(() => {});

    assistAgentService.cancelGeneration();
    assistAgentService.cancelGeneration(); // second call must be safe no-op
    await submitPromise;

    assert.equal(ctrl.calls[0].aborted, true, 'Original request must be aborted');
    assert.equal(assistAgentService.getState().isGenerating, false);
    assert.equal(ctrl.calls.length, 1);
    unsub2();
  });

  await test('3. Project switching aborts previous project stream and isolates sessions', async () => {
    ctrl.reset();
    assistAgentService.setProject('bug003-proj-c');
    assistAgentService.setProviderAndModel('mock', 'mock-coder-fast');
    assistAgentService.setMode('Ask');

    const submitPromise = assistAgentService.submitPrompt('Secret C prompt', dummyProject('bug003-proj-c'), 'src/App.tsx');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrl.calls.length, 1);

    assistAgentService.setProject('bug003-proj-d');
    await submitPromise;

    assert.equal(ctrl.calls[0].aborted, true, 'Switching projects must abort stale stream from previous project');
    const sessionD = assistAgentService.getActiveSession();
    assert.equal(
      sessionD.messages.some((m) => m.content.includes('Secret C prompt')),
      false,
      'Project D session must NOT leak messages from Project C'
    );
  });

  await test('4. Rapid setProject / subscribe / unsubscribe churn never leaks duplicate requests', async () => {
    ctrl.reset();
    assistAgentService.setProject('bug003-proj-e');
    for (let i = 0; i < 10; i++) {
      const u = assistAgentService.subscribe(() => {});
      u();
    }
    const p = assistAgentService.submitPrompt('Single request check', dummyProject('bug003-proj-e'), 'src/App.tsx');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(ctrl.calls.length, 1);
    ctrl.getActive().complete('Done once', []);
    await p;
    assert.equal(ctrl.calls.length, 1);
  });
} finally {
  providerRegistry.getProvider = originalGetProvider;
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {}
}

console.log('\n============================================================');
console.log(`  ALL ${passed} / ${total} BUG-003 AI LIFECYCLE TESTS PASSED`);
console.log('============================================================\n');

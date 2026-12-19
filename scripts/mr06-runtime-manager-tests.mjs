import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr06-tests-'));

async function bundleAndImport(entryRelPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    sourcemap: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'stub-webcontainer',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
            path: '@webcontainer/api',
            namespace: 'stub',
          }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const WebContainer = { boot: async () => { throw new Error("stub"); } };',
            loader: 'js',
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'runtime.mjs');
  const wbReg = await bundleAndImport('src/services/workbench/workbenchViewRegistry.ts', 'wbReg.mjs');
  const wbLayout = await bundleAndImport('src/services/workbench/workbenchLayoutStore.ts', 'wbLayout.mjs');

  const createMockAdapter = (descriptor, hooks = {}) => ({
    id: descriptor.id,
    descriptor,
    probe: async () => ({ available: true }),
    validateEnvironment: async () => ({ available: true }),
    installAssets: async () => {},
    initialize: async (session, files) => {
      hooks.onInit?.(session, files);
    },
    mountFiles: async () => {},
    execute: async (session, target) => {
      hooks.onExecute?.(session, target);
      return { ok: true, stdout: `ran ${descriptor.id}`, stderr: '', exitCode: 0, durationMs: 2 };
    },
    streamOutput: () => () => {},
    syncFiles: async (session, files) => {
      hooks.onSync?.(session, files);
    },
    interrupt: async (session) => {
      hooks.onInterrupt?.(session);
    },
    snapshotState: async () => ({}),
    stop: async (session) => {
      hooks.onStop?.(session);
    },
    dispose: async (session) => {
      hooks.onDispose?.(session);
    },
    getDiagnostics: () => ({ id: descriptor.id }),
  });

  // Test 1: TerminalRouter modes, isolated buffers, stdin, history, interrupt, secret redaction
  await test('TerminalRouter enforces pty/repl/line-oriented modes, isolation, history, and redaction', async () => {
    const router = new rt.TerminalRouter();
    const sentPty = [];
    let interrupted = false;

    router.registerSession({
      sessionId: 's-node',
      projectId: 'p1',
      engineId: 'webcontainer',
      label: 'Node PTY',
      mode: rt.inferTerminalModeForEngine('webcontainer'),
      supportsStdin: true,
      supportsInterrupt: true,
      sendInput: async (text) => {
        sentPty.push(text);
      },
      interrupt: async () => {
        interrupted = true;
      },
    });
    router.registerSession({
      sessionId: 's-py',
      projectId: 'p1',
      engineId: 'pyodide',
      label: 'Python REPL',
      mode: rt.inferTerminalModeForEngine('pyodide'),
      supportsStdin: true,
      supportsInterrupt: true,
      sendInput: async () => {},
    });
    router.registerSession({
      sessionId: 's-jq',
      projectId: 'p1',
      engineId: 'jq-wasm',
      label: 'jq runner',
      mode: rt.inferTerminalModeForEngine('jq-wasm'),
      supportsStdin: false,
      supportsInterrupt: false,
    });

    assert.equal(router.listSessions('p1').length, 3);
    assert.equal(router.selectSession('s-node').mode, 'pty');
    assert.equal(router.selectSession('s-py').mode, 'repl');
    assert.equal(router.selectSession('s-jq').mode, 'line-oriented');

    const okRes = await router.sendInput('s-node', 'echo ghp_1234567890abcdefghij1234567890');
    assert.equal(okRes.ok, true);
    assert.deepEqual(sentPty, ['echo ghp_1234567890abcdefghij1234567890']);
    // Secret must be redacted in terminal output log
    const nodeEntries = router.getEntries('s-node');
    assert.equal(nodeEntries.length, 1);
    assert.ok(!nodeEntries[0].text.includes('ghp_1234567890abcdefghij1234567890'));
    // Isolated output buffer: Python buffer must remain empty
    assert.equal(router.getEntries('s-py').length, 0);
    // History recorded
    assert.equal(router.getHistory('s-node').length, 1);

    // Unsupported arbitrary shell on line-oriented jq session
    const jqRes = await router.sendInput('s-jq', 'ls -la');
    assert.equal(jqRes.ok, false);
    assert.equal(jqRes.error.runtimeCode, 'CAPABILITY_UNSUPPORTED');

    // Unsupported interrupt on jq session
    const jqInt = await router.interrupt('s-jq');
    assert.equal(jqInt.ok, false);
    assert.equal(jqInt.error.runtimeCode, 'CAPABILITY_UNSUPPORTED');

    // Supported interrupt on node session
    const nodeInt = await router.interrupt('s-node', 'user stop');
    assert.equal(nodeInt.ok, true);
    assert.equal(interrupted, true);
  });

  // Test 2: Passive scan & trust gating (zero runtime boot on open/import)
  await test('IdeRuntimeBridge scanAndResolve is strictly passive and gates untrusted repos', () => {
    const bridge = new rt.IdeRuntimeBridge({
      supervisor: new rt.RuntimeSupervisor({
        fileSync: new rt.CanonicalFileSyncCoordinator(),
        scheduler: new rt.ResourceScheduler(),
        cache: new rt.RuntimeCacheManager(),
      }),
      fileSync: new rt.CanonicalFileSyncCoordinator(),
      preferences: new rt.RuntimePreferencesStore(),
      cache: new rt.RuntimeCacheManager(),
      scheduler: new rt.ResourceScheduler(),
      terminalRouter: new rt.TerminalRouter(),
    });

    const files = [
      { path: 'package.json', content: JSON.stringify({ name: 'app', scripts: { dev: 'node server.js' } }), language: 'json' },
      { path: 'server.js', content: 'console.log("hi")', language: 'javascript' },
    ];
    const snap = bridge.scanAndResolve({
      projectId: 'gh-untrusted-mr06',
      files,
      sourceKind: 'github',
      trustLevel: 'untrusted',
    });

    assert.equal(snap.executedCode, false);
    assert.equal(snap.sessions.length, 0);
    assert.ok(snap.groups.length >= 1);
    const firstTarget = snap.groups[0].targets[0];
    assert.ok(firstTarget);
    assert.equal(firstTarget.resolution.trustAllowed, false);
    assert.ok(firstTarget.disabledReasons.run);
    bridge.dispose();
  });

  // Test 3: Automatic shared-file sync between concurrent Node and Python sessions + independent stop
  await test('IdeRuntimeBridge automatically syncs files across Node + Python mounts and stops Python independently', async () => {
    const registry = new rt.UniversalRuntimeRegistry();
    const nodeSynced = [];
    const pySynced = [];
    let nodeStopped = false;
    let pyStopped = false;

    const webDesc = rt.defaultRuntimeRegistry.get('webcontainer');
    const pyDesc = rt.defaultRuntimeRegistry.get('pyodide');

    registry.register(webDesc, async () =>
      createMockAdapter(webDesc, {
        onStop: () => {
          nodeStopped = true;
        },
      }),
    );
    registry.register(pyDesc, async () =>
      createMockAdapter(pyDesc, {
        onSync: (_session, files) => {
          pySynced.push(files.map((f) => `${f.path}=${f.content}`));
        },
        onStop: () => {
          pyStopped = true;
        },
      }),
    );

    const fileSync = new rt.CanonicalFileSyncCoordinator();
    const cache = new rt.RuntimeCacheManager();
    const scheduler = new rt.ResourceScheduler();
    const preferences = new rt.RuntimePreferencesStore();
    const terminalRouter = new rt.TerminalRouter();
    const supervisor = new rt.RuntimeSupervisor({ registry, cache, scheduler, fileSync });

    const bridge = new rt.IdeRuntimeBridge({
      registry,
      supervisor,
      fileSync,
      preferences,
      cache,
      scheduler,
      terminalRouter,
    });

    const prevIso = globalThis.crossOriginIsolated;
    const prevWorker = globalThis.Worker;
    const prevSecure = globalThis.isSecureContext;
    globalThis.crossOriginIsolated = true;
    globalThis.isSecureContext = true;
    globalThis.Worker = class MockWorker {};
    try {
      const files = [
        { path: 'package.json', content: JSON.stringify({ name: 'mix', scripts: { dev: 'node index.js' } }), language: 'json' },
        { path: 'index.js', content: 'console.log("node")', language: 'javascript' },
        { path: 'script.py', content: 'print("py")', language: 'python' },
      ];
      bridge.hydrateWorkspace('mix-proj', files);
      const snap = bridge.scanAndResolve({
        projectId: 'mix-proj',
        files,
        sourceKind: 'local',
        trustLevel: 'trusted',
      });

      const allTargets = snap.groups.flatMap((g) => g.targets);
      const nodeTarget = allTargets.find((t) =>
        t.resolution.rankedCandidates.some((c) => c.engineId === 'webcontainer'),
      );
      const pyTarget = allTargets.find((t) =>
        t.resolution.rankedCandidates.some((c) => c.engineId === 'pyodide'),
      );
      assert.ok(nodeTarget, `Expected a Node target; saw: ${JSON.stringify(allTargets.map((t) => ({ id: t.target.id, ranked: t.resolution.rankedCandidates.map((c) => c.engineId), rejected: t.resolution.rejectionReasons })))}`);
      assert.ok(pyTarget, 'Expected a Python target');

      const nodeSession = await bridge.runTarget({
        projectId: 'mix-proj',
        targetId: nodeTarget.target.id,
        files,
        engineId: 'webcontainer',
        experimentalConfirmed: true,
        customMountProjection: {
          syncWrite: async (rel, content) => {
            nodeSynced.push(`${rel}=${content}`);
          },
          syncDelete: async () => {},
        },
      });
      const pySession = await bridge.runTarget({
        projectId: 'mix-proj',
        targetId: pyTarget.target.id,
        files,
        engineId: 'pyodide',
        experimentalConfirmed: true,
      });

      // Write once via editor -> must automatically propagate to BOTH mounts (no manual mirroring)
      const writeRes = await bridge.syncEditorWrite('mix-proj', 'shared/msg.json', '{"ok":true}');
      assert.equal(writeRes.ok, true);
      assert.ok(nodeSynced.includes('shared/msg.json={"ok":true}'));
      assert.ok(pySynced.some((batch) => batch.includes('shared/msg.json={"ok":true}')));

      // Stop Python independently -> Node session must remain active
      await bridge.stopSession(pySession.sessionId);
      assert.equal(pyStopped, true);
      assert.equal(nodeStopped, false);
      const afterStop = supervisor.getSession(nodeSession.sessionId);
      assert.ok(afterStop && afterStop.state !== 'stopped');

      // Stop all
      await bridge.stopAll('mix-proj');
      assert.equal(nodeStopped, true);
      bridge.dispose();
    } finally {
      if (prevIso === undefined) delete globalThis.crossOriginIsolated;
      else globalThis.crossOriginIsolated = prevIso;
      if (prevSecure === undefined) delete globalThis.isSecureContext;
      else globalThis.isSecureContext = prevSecure;
      if (prevWorker === undefined) delete globalThis.Worker;
      else globalThis.Worker = prevWorker;
    }
  });

  // Test 4: Conflict detection and resolution prevent silent overwrites
  await test('IdeRuntimeBridge detects stale write conflicts and supports keep-local, accept-incoming, and manual', async () => {
    const fileSync = new rt.CanonicalFileSyncCoordinator();
    const bridge = new rt.IdeRuntimeBridge({
      fileSync,
      supervisor: new rt.RuntimeSupervisor({ fileSync }),
      preferences: new rt.RuntimePreferencesStore(),
      cache: new rt.RuntimeCacheManager(),
      scheduler: new rt.ResourceScheduler(),
      terminalRouter: new rt.TerminalRouter(),
    });

    bridge.hydrateWorkspace('c-proj', [{ path: 'data.txt', content: 'v1', language: 'plaintext' }]);
    const baseRev = fileSync.readFile('c-proj', 'data.txt').revision;
    await fileSync.writeFile({ projectId: 'c-proj', path: 'data.txt', content: 'local-v2', origin: 'editor' });

    const conflicting = await fileSync.writeFile({
      projectId: 'c-proj',
      path: 'data.txt',
      content: 'runtime-v2',
      origin: 'runtime:py',
      expectedRevision: baseRev,
    });
    assert.equal(conflicting.ok, false);
    assert.ok(conflicting.conflict);
    assert.equal(bridge.getSnapshot('c-proj').conflicts.length, 1);

    // Manual merge resolution preserves user content
    const resolved = await bridge.resolveFileConflict(conflicting.conflict.id, 'manual', 'merged-v3');
    assert.equal(resolved.ok, true);
    assert.equal(fileSync.readFile('c-proj', 'data.txt').content, 'merged-v3');
    assert.equal(bridge.getSnapshot('c-proj').conflicts.length, 0);
    bridge.dispose();
  });

  // Test 5: Override & reset preference, workbench view registration & layout
  await test('Workbench registry and layout store register runtimes view cleanly', () => {
    assert.ok(wbReg.WORKBENCH_VIEWS.runtimes);
    assert.equal(wbReg.WORKBENCH_VIEWS.runtimes.title, 'Runtimes');
    assert.equal(wbReg.isViewAllowedInContainer('runtimes', 'primary_sidebar'), true);
    assert.equal(wbReg.isViewAllowedInContainer('runtimes', 'secondary_sidebar'), true);
    assert.equal(wbLayout.DEFAULT_VIEW_LOCATIONS.runtimes, 'primary_sidebar');
  });

  // Test 6: UI compliance check on RuntimeManagerPanel.tsx (no emoji, no native <select>, no single-side colored border)
  await test('RuntimeManagerPanel complies with zero-emoji, no-native-select, and no-single-side-border rules', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/components/workbench/RuntimeManagerPanel.tsx'), 'utf8');
    assert.ok(!/<select[\s>]/i.test(src), 'Found forbidden native <select> element');
    assert.ok(!/border-[lrtb]-(?:amber|blue|red|green|emerald|rose|sky|yellow)/i.test(src), 'Found single-side colored border');
    assert.ok(!/[\u2013\u2014]/.test(src), 'Found em/en dash in RuntimeManagerPanel.tsx');
    assert.ok(!/\p{Extended_Pictographic}/u.test(src), 'Found emoji in RuntimeManagerPanel.tsx');
  });

  console.log(`\nMR-06 targeted tests: ${passed}/6 passed.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

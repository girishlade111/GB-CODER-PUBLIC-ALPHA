/**
 * FX-03 Targeted Unit Tests (sequential, 8 GB RAM safe):
 *  1. Terminal: honest localShell (no fake npm install/audit, exit codes, sanitization,
 *     no emoji/em-dash) + TerminalRouter (repl/line-oriented, stdin, stdout/stderr, history, interrupt).
 *  2. Debugger: jsDebugAdapter real AST instrumentation, verified vs unverified breakpoints,
 *     conditional breakpoints, live call stack, live variables, watch expressions,
 *     stepInto/stepOver/stepOut/pause/continue/stop, TS source-map line mapping,
 *     unsupported runtime actionable reasons.
 *  3. Vision-to-Code: image validation, consent gate, missing BYOK key 401 (no fetch),
 *     cancellation via AbortSignal, secret redaction, diff proposal (no auto-overwrite).
 *  4. AI MockProvider: production exclusion from catalog/providers/models/selection/execution.
 *  5. Analytics: placeholder ID removed, malformed/placeholder rejection, consent & DNT gating.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fx03-tests-'));

async function bundleAndImport(entryRelPath, outName, define = {}) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    sourcemap: false,
    logLevel: 'silent',
    external: [],
    define,
    plugins: [
      {
        name: 'resolve-ts-abs',
        setup(build) {
          const tsAbs = pathToFileURL(path.join(ROOT, 'node_modules/typescript/lib/typescript.js')).href;
          build.onResolve({ filter: /^typescript$/ }, () => ({
            path: tsAbs,
            external: true,
          }));
        },
      },
      {
        name: 'stub-wc',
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
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

async function waitForStatus(adapter, target, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = adapter.getSnapshot();
    if (snap.status === target) return snap;
    if (snap.status === 'error' && target !== 'error') {
      throw new Error(`Adapter entered error state while waiting for "${target}": ${snap.lastError}`);
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for status "${target}", current="${adapter.getSnapshot().status}"`);
}

try {
  // 1. Terminal: localShell & TerminalRouter
  const localShell = await bundleAndImport('src/services/localShell.ts', 'localShell.mjs');
  const terminalRouterMod = await bundleAndImport('src/services/runtime/terminalRouter.ts', 'terminalRouter.mjs');

  await test('localShell: honest npm install/audit messaging & exit codes', () => {
    const ctx = {
      project: {
        projectType: 'react',
        entry: 'src/App.tsx',
        dependencies: { react: '^18.3.1' },
        files: [
          {
            path: 'package.json',
            language: 'json',
            content: JSON.stringify({ name: 'demo', dependencies: { react: '^18.3.1' } }, null, 2),
          },
          { path: 'src/App.tsx', language: 'typescript', content: 'export const App = () => null;\n' },
        ],
      },
      resolvedPackages: [],
      unresolvedPackages: [],
      isResolvingPackages: false,
      history: [],
    };

    const helpRes = localShell.runLocalCommand('help', ctx);
    const helpText = helpRes.output.join('\n');
    assert.equal(helpRes.exitCode, 0);
    assert.match(helpText, /Workspace Operations/i);
    assert.doesNotMatch(helpText, /npm run dev|rm -rf|\bmkdir\b|\bpwd\b/i);
    assert.doesNotMatch(helpText, /[\u{1F300}-\u{1FAFF}\u26A1\u2728\u2714\u2013\u2014]/u);

    const addRes = localShell.runLocalCommand('npm install axios@1.7.0', ctx);
    const addText = addRes.output.join('\n');
    assert.equal(addRes.exitCode, 0);
    assert.match(addText, /manifest entry only/i);
    assert.doesNotMatch(addText, /audited 1 package|in 0\.\d+s/i);
    assert.equal(ctx.project.dependencies.axios, '1.7.0');
    assert.match(ctx.project.files[0].content, /"axios": "\^?1\.7\.0"/);

    const allRes = localShell.runLocalCommand('npm install', ctx);
    const allText = allRes.output.join('\n');
    assert.equal(allRes.exitCode, 0);
    assert.match(allText, /nothing installed/i);
    assert.doesNotMatch(allText, /found 0 vulnerabilities|audited \d+ packages in/i);

    const badPkg = localShell.runLocalCommand('npm i ../../evil', ctx);
    assert.equal(badPkg.exitCode, 1);

    const badCat = localShell.runLocalCommand('cat missing.txt', ctx);
    assert.equal(badCat.exitCode, 1);

    const unknown = localShell.runLocalCommand('grep foo', ctx);
    assert.equal(unknown.notFound, true);
    assert.equal(unknown.exitCode, 127);
  });

  await test('TerminalRouter: routes repl/line-oriented stdin, stdout/stderr, history, interrupt', async () => {
    const router = new terminalRouterMod.TerminalRouter();
    let lastStdin = '';
    let interrupted = false;
    router.registerSession({
      sessionId: 'py-1',
      projectId: 'p1',
      engineId: 'pyodide',
      label: 'Python REPL',
      mode: terminalRouterMod.inferTerminalModeForEngine('pyodide'),
      supportsStdin: true,
      supportsInterrupt: true,
      sendInput: (input) => {
        lastStdin = input;
        router.appendOutput('py-1', 'stdout', `out:${input}`);
      },
      interrupt: () => {
        interrupted = true;
        router.appendOutput('py-1', 'system', 'KeyboardInterrupt');
      },
    });
    assert.equal(terminalRouterMod.inferTerminalModeForEngine('pyodide'), 'repl');
    assert.equal(terminalRouterMod.inferTerminalModeForEngine('php-wasm'), 'line-oriented');

    const res = await router.sendInput('py-1', 'print(2+2)');
    assert.equal(res.ok, true);
    assert.equal(lastStdin, 'print(2+2)');
    assert.deepEqual(router.getHistory('py-1'), ['print(2+2)']);
    assert.ok(router.getEntries('py-1').some((e) => e.stream === 'stdout' && e.text === 'out:print(2+2)'));

    await router.interrupt('py-1', 'Ctrl+C');
    assert.equal(interrupted, true);
    assert.ok(router.getEntries('py-1').some((e) => e.stream === 'system' && e.text === 'KeyboardInterrupt'));
  });

  // 2. Debugger: jsDebugAdapter & unsupported runtimes
  const debugAndTest = await bundleAndImport('src/services/orchestration/debugAndTest.ts', 'debugAndTest.mjs');
  const jsDebugMod = await bundleAndImport('src/services/orchestration/jsDebugAdapter.ts', 'jsDebugAdapter.mjs');

  await test('jsDebugAdapter: verifies real vs blank lines, hits conditional bp, inspects stack/vars/watch, steps & completes', async () => {
    const adapter = jsDebugMod.createJsDebugAdapter();
    const source = [
      '// comment line',
      'function add(a, b) {',
      '  const sum = a + b;',
      '  return sum;',
      '}',
      'let total = 0;',
      'for (let i = 1; i <= 3; i++) {',
      '  total = add(total, i);',
      '}',
      'console.log("total=" + total);',
    ].join('\n');

    const bpComment = adapter.setBreakpoint('demo.js', 1);
    const bpExec = adapter.setBreakpoint('demo.js', 8, 'i === 2');
    await adapter.verifyBreakpointsForSource('demo.js', source);
    const afterVerify = adapter.listBreakpoints();
    assert.equal(afterVerify.find((b) => b.id === bpComment.id).verified, false);
    assert.equal(afterVerify.find((b) => b.id === bpExec.id).verified, true);

    await adapter.start({ entryFile: 'demo.js', source, forceDirectRunner: true });
    const paused1 = await waitForStatus(adapter, 'paused');
    assert.equal(paused1.pausedFrame.line, 8);
    assert.ok(paused1.variables.some((v) => v.name === 'i' && v.value === '2'));
    assert.ok(paused1.variables.some((v) => v.name === 'total' && v.value === '1'));

    const watchOk = await adapter.evaluateWatch('total + i');
    assert.equal(watchOk.ok, true);
    assert.equal(watchOk.value, '3');

    const watchErr = await adapter.evaluateWatch('nonExistentVar.prop');
    assert.equal(watchErr.ok, false);
    assert.ok(watchErr.error);

    // Step into add()
    await adapter.stepInto();
    const pausedInFn = await waitForStatus(adapter, 'paused');
    assert.equal(pausedInFn.callStack[0].name, 'add');
    assert.ok(pausedInFn.callStack.some((f) => f.name === '<module>'));
    assert.equal(pausedInFn.pausedFrame.line, 3);
    assert.ok(pausedInFn.variables.some((v) => v.name === 'a' && v.value === '1'));
    assert.ok(pausedInFn.variables.some((v) => v.name === 'b' && v.value === '2'));

    // Step over to return sum;
    await adapter.stepOver();
    const pausedLine4 = await waitForStatus(adapter, 'paused');
    assert.equal(pausedLine4.pausedFrame.line, 4);
    assert.ok(pausedLine4.variables.some((v) => v.name === 'sum' && v.value === '3'));

    // Step out back to caller
    await adapter.stepOut();
    const pausedAfterOut = await waitForStatus(adapter, 'paused');
    assert.equal(pausedAfterOut.callStack[0].name, '<module>');

    // Continue to completion
    await adapter.continue();
    const done = await waitForStatus(adapter, 'completed');
    assert.deepEqual(done.stdout, ['total=6']);
  });

  await test('jsDebugAdapter: transpiles TypeScript with source-map line numbers & stop() cancels', async () => {
    const adapter = jsDebugMod.createJsDebugAdapter();
    const tsSource = [
      'interface Pair { a: number; b: number; }',
      'function multiply(p: Pair): number {',
      '  const product: number = p.a * p.b;',
      '  return product;',
      '}',
      'const ans: number = multiply({ a: 6, b: 7 });',
      'console.log(ans);',
    ].join('\n');

    adapter.setBreakpoint('math.ts', 3);
    await adapter.verifyBreakpointsForSource('math.ts', tsSource);
    assert.equal(adapter.capabilities.sourceMaps, true);

    await adapter.start({ entryFile: 'math.ts', source: tsSource, forceDirectRunner: true });
    const paused = await waitForStatus(adapter, 'paused');
    assert.equal(paused.callStack[0].name, 'multiply');
    assert.equal(paused.pausedFrame.line, 3);

    await adapter.stop();
    assert.equal(adapter.getSnapshot().status, 'stopped');
  });

  await test('debugAndTest: unsupported runtimes disable all capabilities with actionable reasons', () => {
    for (const rid of ['webcontainer', 'pyodide', 'php-wasm', 'ruby-wasm', 'dotnet-wasm']) {
      const adapter = debugAndTest.createUnsupportedDebugAdapter(rid);
      assert.equal(Object.values(adapter.capabilities).every((v) => v === false), true);
      const reason = debugAndTest.getDebugUnsupportedReason(rid);
      assert.ok(reason.length > 40, `Expected actionable reason for ${rid}`);
    }
  });

  // 3. Vision-to-Code
  const visionMod = await bundleAndImport('src/services/ai/visionToCodeService.ts', 'visionToCode.mjs');

  await test('visionToCodeService: validates images, enforces consent & BYOK key, supports cancel & redacts key', async () => {
    assert.equal(visionMod.validateVisionImage({ type: 'image/png', size: 1024 }).valid, true);
    assert.equal(visionMod.validateVisionImage({ type: 'image/jpeg', size: 2048 }).valid, true);
    assert.equal(visionMod.validateVisionImage({ type: 'image/webp', size: 2048 }).valid, true);
    assert.equal(visionMod.validateVisionImage({ type: 'image/svg+xml', size: 512 }).valid, false);
    assert.equal(visionMod.validateVisionImage({ type: 'image/png', size: 0 }).valid, false);
    assert.equal(visionMod.validateVisionImage({ type: 'image/png', size: 6 * 1024 * 1024 }).valid, false);

    let fetchCalls = 0;
    const noConsent = await visionMod.generateCodeFromScreenshot(
      {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        framework: 'html-tailwind',
        model: 'gemini-1.5-flash',
        consentToSendImage: false,
        apiKey: 'AIzaTESTKEY1234567890',
      },
      async () => {
        fetchCalls++;
        throw new Error('should not be called');
      },
    );
    assert.equal(noConsent.ok, false);
    assert.equal(fetchCalls, 0);

    const noKey = await visionMod.generateCodeFromScreenshot(
      {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        framework: 'html-tailwind',
        model: 'gemini-1.5-flash',
        consentToSendImage: true,
        apiKey: '',
      },
      async () => {
        fetchCalls++;
        throw new Error('should not be called');
      },
    );
    assert.equal(noKey.ok, false);
    assert.equal(noKey.statusCode, 401);
    assert.equal(fetchCalls, 0);

    // Key redaction on error
    const leaked = await visionMod.generateCodeFromScreenshot(
      {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        framework: 'html-tailwind',
        model: 'gemini-1.5-flash',
        consentToSendImage: true,
        apiKey: 'AIzaFakeSecretKey9876543210123456789',
      },
      async () =>
        new Response(JSON.stringify({ error: 'Upstream rejected AIzaFakeSecretKey9876543210123456789' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    assert.equal(leaked.ok, false);
    assert.doesNotMatch(leaked.error, /AIzaFakeSecretKey/);
    assert.match(leaked.error, /REDACTED_API_KEY/);

    // Cancellation via AbortSignal
    const controller = new AbortController();
    controller.abort();
    const cancelled = await visionMod.generateCodeFromScreenshot(
      {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        framework: 'react-tailwind',
        model: 'gemini-1.5-pro',
        consentToSendImage: true,
        apiKey: 'AIzaValidTestKey123456',
        signal: controller.signal,
      },
      async (_url, init) => {
        if (init?.signal?.aborted) {
          const e = new Error('aborted');
          e.name = 'AbortError';
          throw e;
        }
        return new Response(JSON.stringify({ code: '<div />' }), { status: 200 });
      },
    );
    assert.equal(cancelled.ok, false);
    assert.match(cancelled.error, /cancelled/i);

    // Successful generation builds pending diff proposal without auto-overwrite
    const okRes = await visionMod.generateCodeFromScreenshot(
      {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        framework: 'react-tailwind',
        model: 'gemini-1.5-flash',
        userPrompt: 'Clean card',
        consentToSendImage: true,
        apiKey: 'AIzaValidTestKey123456',
      },
      async () =>
        new Response(JSON.stringify({ code: 'export default function Card() { return <div>Hi</div>; }', framework: 'react-tailwind', model: 'gemini-1.5-flash' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    assert.equal(okRes.ok, true);
    const propNew = visionMod.buildVisionProposal(okRes, undefined);
    assert.equal(propNew.action, 'create');
    assert.equal(propNew.status, 'pending');
    const propMod = visionMod.buildVisionProposal(okRes, 'old code');
    assert.equal(propMod.action, 'modify');
    assert.equal(propMod.originalContent, 'old code');
  });

  // 4. AI MockProvider production restriction
  const aiTypesProd = await bundleAndImport('src/services/ai/types.ts', 'aiTypesProd.mjs', {
    'process.env.NODE_ENV': '"production"',
  });
  const registryProd = await bundleAndImport('src/services/ai/providerRegistry.ts', 'registryProd.mjs', {
    'process.env.NODE_ENV': '"production"',
  });
  const mockProd = await bundleAndImport('src/services/ai/providers/mockProvider.ts', 'mockProd.mjs', {
    'process.env.NODE_ENV': '"production"',
  });
  const keyMgrProd = await bundleAndImport('src/services/ai/keyManager.ts', 'keyMgrProd.mjs', {
    'process.env.NODE_ENV': '"production"',
  });

  await test('MockProvider: excluded from production catalog/providers/models & refuses execution', async () => {
    assert.equal(aiTypesProd.isMockProviderAllowed({ PROD: true, MODE: 'production' }), false);
    assert.equal(aiTypesProd.isMockProviderAllowed({ DEV: true, MODE: 'development' }), true);
    assert.equal(aiTypesProd.isMockProviderAllowed({ PROD: false, MODE: 'test' }), true);

    assert.equal(registryProd.providerRegistry.getProviderCatalog().some((p) => p.id === 'mock'), false);
    assert.equal(registryProd.providerRegistry.getAllProviders().some((p) => p.id === 'mock'), false);
    assert.equal(registryProd.providerRegistry.getAllModels().some((m) => m.providerId === 'mock'), false);
    assert.throws(() => registryProd.providerRegistry.setActiveProvider('mock'));
    assert.throws(() => registryProd.providerRegistry.getProvider('mock'));

    assert.equal(keyMgrProd.keyManager.hasApiKey('mock'), false);
    assert.equal(keyMgrProd.keyManager.isOriginAuthorized('mock'), false);

    const mp = new mockProd.MockProvider();
    const conn = await mp.testConnection('');
    assert.equal(conn.success, false);
    let threw = false;
    try {
      await mp.streamChat(
        [{ id: '1', role: 'user', content: 'hi', timestamp: 0 }],
        { model: 'mock-default' },
        () => {},
      );
    } catch {
      threw = true;
    }
    assert.equal(threw, true);
  });

  // 5. Analytics privacy & placeholder removal
  const analyticsUtil = await bundleAndImport('src/utils/analytics.ts', 'analyticsUtil.mjs');
  const analyticsSvc = await bundleAndImport('src/services/analytics.ts', 'analyticsSvc.mjs');

  await test('Analytics: placeholder removed, invalid IDs rejected, disabled by default without consent/DNT off', () => {
    assert.equal(analyticsUtil.GA_MEASUREMENT_ID, '');
    assert.equal(analyticsUtil.isValidGaMeasurementId('G-XXXXXXXXXX'), false);
    assert.equal(analyticsUtil.isValidGaMeasurementId('G-xxxxxxxxxx'), false);
    assert.equal(analyticsUtil.isValidGaMeasurementId(''), false);
    assert.equal(analyticsUtil.isValidGaMeasurementId('UA-12345-1'), false);
    assert.equal(analyticsUtil.isValidGaMeasurementId('G-12AB34CD56'), true);
    assert.equal(analyticsUtil.isAnalyticsEnabled(), false);
    assert.equal(analyticsUtil.isAnalyticsEnabled('G-12AB34CD56'), false);
    assert.equal(analyticsUtil.initGA('G-12AB34CD56'), false);
    assert.equal(analyticsSvc.analyticsService.initialize('G-12AB34CD56'), false);
  });

  console.log(`\nFX-03 Unit Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

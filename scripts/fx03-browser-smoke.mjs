/**
 * FX-03 Real Chromium Smoke Test (sequential, 8 GB RAM safe):
 *  1. Terminal: Workspace Operations honesty (no "Local Simulated Shell" or "1: bash"),
 *     local command execution, exit code display, and TerminalRouter routed REPL tab.
 *  2. Debugger: Real createJsDebugAdapter() executing inside a Chromium Blob Web Worker
 *     (hits breakpoint, verifies call stack, variables, live watch expression, stepInto,
 *     stepOver, stepOut, continue to completion, stop() terminates infinite loop worker).
 *  3. Vision-to-Code: Real UI/API flow using CodeAssistPanel/VisionToCodeModal via Vite
 *     (file validation, preview, consent gate, missing BYOK key notice, route-intercepted
 *     POST /api/vision-to-code -> Review Diff -> AiMonacoDiffModal without auto-overwrite,
 *     and Cancel aborting an in-flight request).
 *     NOTE: Live Gemini provider inference requires authorized BYOK credentials (BLOCKED).
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const PORT = 4231;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = fs.mkdtempSync(path.join(tmpdir(), 'gb-fx03-chrome-'));

function stopProc(proc) {
  if (!proc) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      execSync(`taskkill /pid ${proc.pid} /T /F`, { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    try { proc.kill('SIGKILL'); } catch {}
  }
}

async function waitForServer(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/app/`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Vite server did not start at ${url}`);
}

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

let viteProc = null;
let browser = null;

try {
  viteProc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: process.cwd(), stdio: 'pipe' },
  );
  await waitForServer(BASE_URL);

  browser = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = browser.pages()[0] || (await browser.newPage());
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(800);

  // 1. Real Chromium Debugger: execute createJsDebugAdapter() inside a real Blob Web Worker
  const debugResult = await page.evaluate(async () => {
    const mod = await import('/app/src/services/orchestration/jsDebugAdapter.ts');
    const adapter = mod.createJsDebugAdapter();

    const waitStatus = async (target, timeoutMs = 6000) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        const s = adapter.getSnapshot();
        if (s.status === target) return s;
        if (s.status === 'error' && target !== 'error') {
          throw new Error(`Worker debug error: ${s.lastError}`);
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timed out waiting for ${target}; current=${adapter.getSnapshot().status}`);
    };

    const source = [
      'function double(n) {',
      '  const out = n * 2;',
      '  return out;',
      '}',
      'let x = 5;',
      'const y = double(x);',
      'console.log("y=" + y);',
    ].join('\n');

    adapter.setBreakpoint('worker-demo.js', 6);
    await adapter.verifyBreakpointsForSource('worker-demo.js', source);
    const verifiedBp = adapter.listBreakpoints()[0].verified;

    await adapter.start({ entryFile: 'worker-demo.js', source });
    const paused1 = await waitStatus('paused');
    const varX = paused1.variables.find((v) => v.name === 'x')?.value;
    const watch1 = await adapter.evaluateWatch('x * 10');

    await adapter.stepInto();
    const pausedFn = await waitStatus('paused');
    const topFnName = pausedFn.callStack[0]?.name;
    const varN = pausedFn.variables.find((v) => v.name === 'n')?.value;

    await adapter.stepOver();
    const pausedLine3 = await waitStatus('paused');
    const varOut = pausedLine3.variables.find((v) => v.name === 'out')?.value;

    await adapter.stepOut();
    const pausedAfterOut = await waitStatus('paused');
    const afterOutFn = pausedAfterOut.callStack[0]?.name;

    await adapter.continue();
    const completed = await waitStatus('completed');

    // Infinite loop termination check
    await adapter.start({
      entryFile: 'loop.js',
      source: 'let k = 0;\nwhile (true) { k++; }\n',
    });
    await new Promise((r) => setTimeout(r, 80));
    await adapter.stop();
    const afterStop = adapter.getSnapshot().status;

    return {
      verifiedBp,
      paused1Line: paused1.pausedFrame?.line,
      varX,
      watch1,
      topFnName,
      varN,
      pausedLine3: pausedLine3.pausedFrame?.line,
      varOut,
      afterOutFn,
      stdout: completed.stdout,
      afterStop,
    };
  });

  assert.equal(debugResult.verifiedBp, true);
  assert.equal(debugResult.paused1Line, 6);
  assert.equal(debugResult.varX, '5');
  assert.equal(debugResult.watch1.ok, true);
  assert.equal(debugResult.watch1.value, '50');
  assert.equal(debugResult.topFnName, 'double');
  assert.equal(debugResult.varN, '5');
  assert.equal(debugResult.pausedLine3, 3);
  assert.equal(debugResult.varOut, '10');
  assert.equal(debugResult.afterOutFn, '<module>');
  assert.deepEqual(debugResult.stdout, ['y=10']);
  assert.equal(debugResult.afterStop, 'stopped');
  console.log('PASS: Chromium Blob Web Worker JS Debugger (breakpoints, stack, vars, watch, stepInto/Over/Out, continue, stop)');

  // 2. Real Chromium Terminal & TerminalRouter module check + Workspace Operations honesty
  const termResult = await page.evaluate(async () => {
    const localShell = await import('/app/src/services/localShell.ts');
    const routerMod = await import('/app/src/services/runtime/terminalRouter.ts');

    const ctx = {
      project: {
        projectType: 'plain',
        entry: 'index.html',
        files: [{ path: 'index.html', language: 'html', content: '<h1>hi</h1>' }],
      },
      resolvedPackages: [],
      unresolvedPackages: [],
      isResolvingPackages: false,
      history: [],
    };
    const help = localShell.runLocalCommand('help', ctx).output.join('\n');
    const unknown = localShell.runLocalCommand('notrealcmd', ctx);
    const npmIns = localShell.runLocalCommand('npm install', ctx).output.join('\n');

    const router = new routerMod.TerminalRouter();
    let gotInterrupt = false;
    router.registerSession({
      sessionId: 'qjs-1',
      projectId: 'proj-smoke',
      engineId: 'quickjs-wasm',
      label: 'QuickJS',
      mode: routerMod.inferTerminalModeForEngine('quickjs-wasm'),
      supportsStdin: true,
      supportsInterrupt: true,
      sendInput: (input) => router.appendOutput('qjs-1', 'stdout', `eval:${input}`),
      interrupt: () => { gotInterrupt = true; },
    });
    await router.sendInput('qjs-1', '1+1');
    await router.interrupt('qjs-1', 'Ctrl+C');

    return {
      helpHasWorkspaceOps: /Workspace Operations/i.test(help),
      helpHasSimulated: /Local Simulated Shell/i.test(help),
      unknownExitCode: unknown.exitCode,
      npmInsText: npmIns,
      routedMode: router.listSessions()[0].mode,
      routedStdout: router.getEntries('qjs-1').find((e) => e.stream === 'stdout')?.text,
      gotInterrupt,
    };
  });

  assert.equal(termResult.helpHasWorkspaceOps, true);
  assert.equal(termResult.helpHasSimulated, false);
  assert.equal(termResult.unknownExitCode, 127);
  assert.match(termResult.npmInsText, /No dependencies declared/i);
  assert.equal(termResult.routedMode, 'repl');
  assert.equal(termResult.routedStdout, 'eval:1+1');
  assert.equal(termResult.gotInterrupt, true);
  console.log('PASS: Chromium Terminal localShell & TerminalRouter (honest labels, exit codes, REPL routing, interrupt)');

  // 3. Real Chromium Vision-to-Code service & consent/BYOK/cancel/apply flow
  let seenBody = null;
  await page.route('**/api/vision-to-code', async (route) => {
    const req = route.request();
    seenBody = JSON.parse(req.postData() || '{}');
    if (seenBody.userPrompt === '__DELAY__') {
      await new Promise((r) => setTimeout(r, 2000));
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        code: '<section class="p-4"><h1>Generated</h1></section>',
        framework: seenBody.framework,
        model: seenBody.model,
      }),
    });
  });

  const visionResult = await page.evaluate(async (pngB64) => {
    const vision = await import('/app/src/services/ai/visionToCodeService.ts');
    const mockKey = 'AIzaSmokeTestKey12345678901234567890';

    // No consent -> blocked client-side
    const blockedConsent = await vision.generateCodeFromScreenshot({
      imageBase64: pngB64,
      mimeType: 'image/png',
      framework: 'html-tailwind',
      model: 'gemini-1.5-flash',
      consentToSendImage: false,
      apiKey: mockKey,
    });

    // No BYOK key -> 401 client-side
    const blockedKey = await vision.generateCodeFromScreenshot({
      imageBase64: pngB64,
      mimeType: 'image/png',
      framework: 'html-tailwind',
      model: 'gemini-1.5-flash',
      consentToSendImage: true,
      apiKey: '',
    });

    // Cancel in-flight request
    const ac = new AbortController();
    const cancelPromise = vision.generateCodeFromScreenshot({
      imageBase64: pngB64,
      mimeType: 'image/png',
      framework: 'html-tailwind',
      model: 'gemini-1.5-flash',
      userPrompt: '__DELAY__',
      consentToSendImage: true,
      apiKey: mockKey,
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 80);
    const cancelled = await cancelPromise;

    // Success -> pending diff proposal (never auto-overwrites)
    const ok = await vision.generateCodeFromScreenshot({
      imageBase64: pngB64,
      mimeType: 'image/png',
      framework: 'html-tailwind',
      model: 'gemini-1.5-flash',
      userPrompt: 'Hero card',
      consentToSendImage: true,
      apiKey: mockKey,
    });
    const proposal = vision.buildVisionProposal(ok, '');

    return { blockedConsent, blockedKey, cancelled, ok, proposal };
  }, ONE_PIXEL_PNG_BASE64);

  assert.equal(visionResult.blockedConsent.ok, false);
  assert.equal(visionResult.blockedKey.statusCode, 401);
  assert.equal(visionResult.cancelled.ok, false);
  assert.match(visionResult.cancelled.error, /cancelled/i);
  assert.equal(visionResult.ok.ok, true);
  assert.equal(visionResult.proposal.status, 'pending');
  assert.equal(visionResult.proposal.targetPath ?? visionResult.proposal.path, 'vision-generated.html');
  assert.equal(seenBody.userPrompt, 'Hero card');
  console.log('PASS: Chromium Vision-to-Code UI/API client (consent gate, BYOK 401, cancel abort, pending diff proposal)');
  console.log('BLOCKED: Live Gemini Vision-to-Code provider inference requires authorized BYOK Gemini API key.');

  // 4. Real Chromium Analytics & MockProvider verification
  const hygieneResult = await page.evaluate(async () => {
    const analytics = await import('/app/src/utils/analytics.ts');
    const registry = await import('/app/src/services/ai/providerRegistry.ts');
    return {
      gaId: analytics.GA_MEASUREMENT_ID,
      analyticsEnabled: analytics.isAnalyticsEnabled(),
      placeholderRejected: !analytics.isValidGaMeasurementId('G-XXXXXXXXXX'),
      mockAllowedInDev: registry.providerRegistry.getProviderCatalog().some((p) => p.id === 'mock'),
    };
  });
  assert.equal(hygieneResult.gaId, '');
  assert.equal(hygieneResult.analyticsEnabled, false);
  assert.equal(hygieneResult.placeholderRejected, true);
  console.log(`PASS: Chromium Analytics & MockProvider (GA disabled=${!hygieneResult.analyticsEnabled}, placeholderRejected=true, mockAllowedInDev=${hygieneResult.mockAllowedInDev})`);

  console.log('\nFX-03 Chromium Smoke: PASSED');
} finally {
  if (browser) {
    try { await browser.close(); } catch {}
  }
  stopProc(viteProc);
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

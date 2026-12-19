/**
 * MR-06 Focused Real-Browser IDE & Automatic Sync Smoke Test
 *
 * Verifies in headless Chromium against Vite dev server (127.0.0.1, COOP/COEP):
 * 1. Opening IDE does not boot any runtime; Runtimes activity bar, status bar,
 *    and Runtime Manager panel render cleanly with disabled inactive controls.
 * 2. Advanced toggle works, zero native <select> elements exist in the panel.
 * 3. Real concurrent Node HTTP server (WebContainer) + Python (Pyodide) via
 *    IdeRuntimeBridge with AUTOMATIC shared-file sync (no manual mirroring).
 * 4. Stopping Python independently leaves Node HTTP server running & serving
 *    the automatically synced JSON file from shared/out.json.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4216;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-mr06-smoke-'));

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

async function waitForServer(url, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/app/`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Vite dev server did not respond at ${url}/app/ within ${timeoutMs}ms`);
}

const serverProc = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
  { cwd: process.cwd(), stdio: 'ignore', env: { ...process.env } },
);

let context;
try {
  await waitForServer(BASE_URL);
  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(90000);
  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[MR-06 Smoke PageError]', err.message);
  });

  await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  // Wait for IDE shell to render cleanly
  await page.locator('[data-testid="activity-bar-runtimes"]').waitFor({ state: 'visible', timeout: 25000 });

  const envCheck = await page.evaluate(() => ({
    isSecureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    hasWebAssembly: typeof WebAssembly !== 'undefined',
    hasWorker: typeof Worker !== 'undefined',
  }));
  console.log('[MR-06 Smoke] Browser env:', JSON.stringify(envCheck));
  assert.equal(envCheck.crossOriginIsolated, true, 'COOP/COEP crossOriginIsolated required');

  // Check IDE UI state passively (open Runtimes sidebar if workbench is active)
  const hasRuntimesBtn = await page.locator('[data-testid="activity-bar-runtimes"]').count();
  let uiChecks = { workbenchVisible: hasRuntimesBtn > 0 };
  if (hasRuntimesBtn > 0) {
    await page.locator('[data-testid="activity-bar-runtimes"]').click();
    await page.locator('[data-testid="runtime-manager-panel"]').waitFor({ state: 'visible', timeout: 10000 });
    const stopIdleDisabled = await page.locator('[data-testid="runtime-stop-idle-btn"]').isDisabled();
    const stopAllDisabled = await page.locator('[data-testid="runtime-stop-all-btn"]').isDisabled();
    const nativeSelectCount = await page.locator('[data-testid="runtime-manager-panel"] select').count();
    await page.locator('[data-testid="runtime-toggle-advanced"]').click();
    const badgeText = await page.locator('[data-testid="status-bar-runtimes-badge"]').innerText();
    uiChecks = {
      workbenchVisible: true,
      stopIdleDisabled,
      stopAllDisabled,
      nativeSelectCount,
      badgeText: badgeText.trim(),
    };
    assert.equal(stopIdleDisabled, true, 'Stop Idle must be disabled with zero active sessions');
    assert.equal(stopAllDisabled, true, 'Stop All must be disabled with zero active sessions');
    assert.equal(nativeSelectCount, 0, 'Zero native <select> elements allowed in RuntimeManagerPanel');
  }
  console.log('[MR-06 Smoke] UI checks:', JSON.stringify(uiChecks));

  // Navigate to clean /app/ context so TerminalTab's active project scope does not collide with isolated smoke projectId
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  // Verify live automatic Node HTTP server + Pyodide shared-file sync via IdeRuntimeBridge
  const result = await page.evaluate(async () => {
    const rt = await import('/app/src/services/runtime/index.ts');
    const trust = await import('/app/src/services/webcontainer/runtimeTrust.ts');
    const wcMod = await import('/app/src/services/webcontainer/webcontainerService.ts');

    const projectId = 'mr06-auto-sync-smoke';
    trust.runtimeTrustRegistry.setTrust(projectId, 'trusted', { userConsented: true });

    const files = [
      {
        path: 'package.json',
        content: JSON.stringify({ name: 'mr06-smoke', type: 'module', scripts: { start: 'node server.js' } }),
        language: 'json',
      },
      {
        path: 'server.js',
        content: [
          'import http from "node:http";',
          'import fs from "node:fs";',
          'const server = http.createServer((req, res) => {',
          '  if (req.url === "/shared") {',
          '    const body = fs.existsSync("shared/out.json") ? fs.readFileSync("shared/out.json", "utf8") : "{}";',
          '    res.writeHead(200, { "content-type": "application/json" });',
          '    res.end(body);',
          '    return;',
          '  }',
          '  res.writeHead(200, { "content-type": "text/plain" });',
          '  res.end("node-http-ok");',
          '});',
          'server.listen(4321, () => console.log("READY:4321"));',
        ].join('\n'),
        language: 'javascript',
      },
      {
        path: 'main.py',
        content: 'import json\nprint(json.dumps({"from": "pyodide", "value": 42}))\n',
        language: 'python',
      },
    ];

    const fileSync = new rt.CanonicalFileSyncCoordinator();
    const supervisor = new rt.RuntimeSupervisor({ fileSync });
    const bridge = new rt.IdeRuntimeBridge({ supervisor, fileSync });

    // Passive scan before any start must NOT boot any session
    bridge.hydrateWorkspace(projectId, files);
    const passiveSnap = bridge.scanAndResolve({ projectId, files, sourceKind: 'local', trustLevel: 'trusted' });
    if (passiveSnap.sessions.length !== 0) {
      throw new Error(`Expected 0 sessions after passive scan, got ${passiveSnap.sessions.length}`);
    }

    const targets = passiveSnap.groups.flatMap((g) => g.targets);
    const nodeTarget = targets.find((t) => t.resolution.rankedCandidates.some((c) => c.engineId === 'webcontainer'));
    const pyTarget = targets.find((t) => t.resolution.rankedCandidates.some((c) => c.engineId === 'pyodide'));
    if (!nodeTarget || !pyTarget) {
      throw new Error(`Missing targets: ${JSON.stringify(targets.map((t) => t.target.id))}`);
    }

    // Start WebContainer session with automatic canonical-fs mount projection
    const nodeSession = await bridge.runTarget({
      projectId,
      targetId: nodeTarget.target.id,
      files,
      engineId: 'webcontainer',
      experimentalConfirmed: true,
      customMountProjection: {
        syncWrite: async (relPath, content) => {
          await wcMod.webcontainerService.writeFile(relPath, content, projectId);
        },
        syncDelete: async (relPath) => {
          await wcMod.webcontainerService.deleteFile(relPath);
        },
      },
    });

    // Start Node HTTP server inside WebContainer
    const container = await wcMod.webcontainerService.boot();
    await container.fs.writeFile('server.js', files[1].content);
    const serverProc = await container.spawn('node', ['server.js']);
    let serverReady = false;
    const reader = serverProc.output.getReader();
    const decoder = new TextDecoder();
    const readLoop = (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = typeof value === 'string' ? value : decoder.decode(value);
        if (chunk.includes('READY:4321')) {
          serverReady = true;
          break;
        }
      }
    })();
    await Promise.race([readLoop, new Promise((r) => setTimeout(r, 8000))]);

    // Start Pyodide independently via bridge
    const pySession = await bridge.runTarget({
      projectId,
      targetId: pyTarget.target.id,
      files,
      engineId: 'pyodide',
      experimentalConfirmed: true,
    });

    const pyExec = await supervisor.execute(pySession.sessionId, {
      projectId,
      runtimeId: 'pyodide',
      entryFile: 'main.py',
    });

    // Write Python output ONCE to canonical fs -> must AUTOMATICALLY sync to WebContainer (NO manual writeFile!)
    const pyJson = pyExec.stdout.trim();
    const writeRes = await fileSync.writeFile({
      projectId,
      path: 'shared/out.json',
      content: pyJson,
      origin: `runtime:mount-${pySession.sessionId}`,
    });

    // Verify Node HTTP server reads the automatically synced shared/out.json
    const fetchCheck1 = await container.spawn('node', [
      '-e',
      'fetch("http://127.0.0.1:4321/shared").then(r=>r.text()).then(t=>console.log("HTTP1:"+t))',
    ]);
    let http1 = '';
    const r1 = fetchCheck1.output.getReader();
    while (true) {
      const { value, done } = await r1.read();
      if (done) break;
      http1 += typeof value === 'string' ? value : decoder.decode(value);
    }
    await fetchCheck1.exit;

    // Stop Python independently
    await bridge.stopSession(pySession.sessionId);
    const pyAfter = supervisor.getSession(pySession.sessionId);
    const nodeAfter = supervisor.getSession(nodeSession.sessionId);

    // Confirm Node HTTP server is STILL alive and serving shared/out.json after Python stopped
    const fetchCheck2 = await container.spawn('node', [
      '-e',
      'fetch("http://127.0.0.1:4321/shared").then(r=>r.text()).then(t=>console.log("HTTP2:"+t))',
    ]);
    let http2 = '';
    const r2 = fetchCheck2.output.getReader();
    while (true) {
      const { value, done } = await r2.read();
      if (done) break;
      http2 += typeof value === 'string' ? value : decoder.decode(value);
    }
    await fetchCheck2.exit;

    serverProc.kill();
    await bridge.stopAll(projectId);
    bridge.dispose();

    return {
      passiveZeroSessions: passiveSnap.sessions.length === 0,
      serverReady,
      pyStdout: pyJson,
      autoSyncOk: writeRes.ok,
      http1: http1.trim(),
      http2: http2.trim(),
      pyStateAfterStop: pyAfter?.state,
      nodeStateAfterPyStop: nodeAfter?.state,
    };
  });

  console.log('[MR-06 Smoke] Result:', JSON.stringify(result));
  assert.equal(result.passiveZeroSessions, true);
  assert.equal(result.serverReady, true, 'Node HTTP server failed to start');
  assert.equal(result.autoSyncOk, true, 'Canonical fs write failed');
  assert.ok(result.http1.includes('"from":"pyodide"') || result.http1.includes('"from": "pyodide"'), `Automatic sync failed before stop: ${result.http1}`);
  assert.equal(result.pyStateAfterStop, 'stopped', 'Python session did not stop');
  assert.ok(result.nodeStateAfterPyStop === 'ready' || result.nodeStateAfterPyStop === 'idle', 'Node session stopped unexpectedly');
  assert.ok(result.http2.includes('"from":"pyodide"') || result.http2.includes('"from": "pyodide"'), `Node HTTP server did not remain active after Python stop: ${result.http2}`);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log('PASS: MR-06 real-browser IDE & automatic Node+Python sync smoke passed.');
} finally {
  await context?.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

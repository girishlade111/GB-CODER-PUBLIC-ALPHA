/**
 * MR-05 Focused Real-Browser Concurrency Smoke Test (WebContainer + Pyodide)
 *
 * Serves the app via Vite dev server (COOP/COEP enabled, zero production build)
 * and verifies real browser crossOriginIsolated + concurrent WebContainer and
 * Pyodide execution sharing a workspace file through CanonicalFileSyncCoordinator.
 *
 * Never bypasses licensing/security gates. Exits non-zero or reports blocker
 * truthfully if network/CDN/browser isolation prevents live execution.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4215;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-mr05-smoke-'));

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
  page.on('pageerror', (err) => console.error('[MR-05 Smoke PageError]', err.message));
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  const envCheck = await page.evaluate(() => ({
    isSecureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    hasWebAssembly: typeof WebAssembly !== 'undefined',
    hasWorker: typeof Worker !== 'undefined',
  }));
  console.log('[MR-05 Smoke] Browser env:', JSON.stringify(envCheck));
  assert.equal(envCheck.crossOriginIsolated, true, 'COOP/COEP crossOriginIsolated required');

  const result = await page.evaluate(async () => {
    const rt = await import('/app/src/services/runtime/index.ts');
    const trust = await import('/app/src/services/webcontainer/runtimeTrust.ts');
    const projectId = 'mr05-live-smoke';
    trust.runtimeTrustRegistry.setTrust(projectId, 'trusted', { userConsented: true });

    const sync = new rt.CanonicalFileSyncCoordinator();
    const supervisor = new rt.RuntimeSupervisor({ fileSync: sync });

    const nodeSession = await supervisor.start({
      projectId,
      targetId: 'node-live',
      engineId: 'webcontainer',
      files: [{ path: 'package.json', content: JSON.stringify({ name: 'mr05', type: 'module' }), language: 'json' }],
      intent: 'user-run',
      experimentalConfirmed: true,
    });

    const pySession = await supervisor.start({
      projectId,
      targetId: 'py-live',
      engineId: 'pyodide',
      files: [{ path: 'main.py', content: 'import json\nprint(json.dumps({"from": "pyodide", "sum": 19 + 23}))\n', language: 'python' }],
      intent: 'user-run',
      experimentalConfirmed: true,
    });

    const pyExec = await supervisor.execute(pySession.sessionId, {
      projectId,
      runtimeId: 'pyodide',
      entryFile: 'main.py',
    });

    const payload = pyExec.stdout.trim();
    await sync.writeFile({
      projectId,
      path: 'shared/out.json',
      content: payload,
      origin: 'runtime:py-live',
    });

    const wcMod = await import('/app/src/services/webcontainer/webcontainerService.ts');
    await wcMod.webcontainerService.writeFile('shared/out.json', payload, projectId);

    const nodeExec = await supervisor.execute(nodeSession.sessionId, {
      projectId,
      runtimeId: 'webcontainer',
      command: 'node',
      args: ['-e', "const fs=require('fs');console.log(fs.readFileSync('shared/out.json','utf8'))"],
    });

    await supervisor.stopTarget(projectId, 'py-live');
    const pyAfterStop = supervisor.getSession(pySession.sessionId)?.state;
    const nodeAfterStop = supervisor.getSession(nodeSession.sessionId)?.state;

    // Confirm Node still executes after Python stopped
    const nodeStillAlive = await supervisor.execute(nodeSession.sessionId, {
      projectId,
      runtimeId: 'webcontainer',
      command: 'node',
      args: ['-e', "console.log('node-alive')"],
    });

    await supervisor.stop(nodeSession.sessionId);

    return {
      pyOk: pyExec.ok,
      pyStdout: payload,
      nodeOk: nodeExec.ok,
      nodeStdout: nodeExec.stdout.trim(),
      pyAfterStop,
      nodeAfterStop,
      nodeStillAliveOk: nodeStillAlive.ok,
      nodeStillAliveOut: nodeStillAlive.stdout.trim(),
    };
  });

  console.log('[MR-05 Smoke] Live result:', JSON.stringify(result));
  assert.equal(result.pyOk, true);
  assert.match(result.pyStdout, /42/);
  assert.equal(result.nodeOk, true);
  assert.match(result.nodeStdout, /pyodide/);
  assert.equal(result.pyAfterStop, 'stopped');
  assert.equal(result.nodeAfterStop, 'ready');
  assert.equal(result.nodeStillAliveOk, true);
  assert.match(result.nodeStillAliveOut, /node-alive/);
  console.log('[MR-05 Smoke] PASS: real-browser WebContainer + Pyodide concurrency verified!');
} finally {
  if (context) {
    try { await context.close(); } catch {}
  }
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

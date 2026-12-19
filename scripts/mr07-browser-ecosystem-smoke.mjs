/**
 * MR-07 Focused Real-Browser Ecosystem & Lazy TerminalTab Smoke Test
 *
 * Verifies in headless Chromium against Vite dev server (127.0.0.1, COOP/COEP):
 * 1. Opening /app/ide and switching to the Terminal tab boots ZERO WebContainer
 *    instances and creates ZERO RuntimeSupervisor sessions without authorized intent.
 * 2. Real WebContainer browser fixtures for newly added templates:
 *    - vite-ts-starter: npm install, tsc --noEmit, vite build (with sourcemap),
 *      vite preview HTTP fetch check, stop.
 *    - hono-starter: npm install, node --test (API + middleware header), HTTP
 *      server start & fetch /api/health, stop.
 *    - fastify-starter: npm install, node --test (app.inject), HTTP server start
 *      & fetch /api/health, stop.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4217;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-mr07-smoke-'));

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
  page.setDefaultTimeout(180000);
  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[MR-07 Smoke PageError]', err.message);
  });

  // 1. Open IDE and Terminal tab -> verify ZERO eager WebContainer boots
  await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });
  await page.locator('[data-testid="activity-bar-runtimes"]').waitFor({ state: 'visible', timeout: 25000 });

  // Open terminal panel if not already visible
  const termContainer = page.locator('[data-testid="terminal-container"]');
  if ((await termContainer.count()) === 0) {
    await page.keyboard.press('Control+`');
    await page.waitForTimeout(1000);
  }

  const startBtnVisible = await page.locator('[data-testid="terminal-start-runtime-btn"]').isVisible().catch(() => false);
  const lazyCheck = await page.evaluate(async () => {
    const wcMod = await import('/app/src/services/webcontainer/webcontainerService.ts');
    const rt = await import('/app/src/services/runtime/index.ts');
    return {
      crossOriginIsolated: window.crossOriginIsolated,
      wcStatus: wcMod.webcontainerService.getState().status,
      wcBooted: Boolean(wcMod.webcontainerService.getInstance?.()),
      supervisorSessionCount: rt.defaultRuntimeSupervisor.listSessions().length,
      routerSessionCount: rt.defaultTerminalRouter.listSessions().length,
    };
  });
  console.log('[MR-07 Smoke] Lazy check:', JSON.stringify({ ...lazyCheck, startBtnVisible }));
  assert.equal(lazyCheck.crossOriginIsolated, true, 'COOP/COEP required');
  assert.equal(lazyCheck.wcStatus, 'idle', `Expected idle WebContainer on IDE/terminal open, got ${lazyCheck.wcStatus}`);
  assert.equal(lazyCheck.wcBooted, false, 'WebContainer must NOT boot without authorized execution intent');
  assert.equal(lazyCheck.supervisorSessionCount, 0, 'Zero supervisor sessions must exist on passive open');

  // 2. Navigate to clean /app/ page and run live WebContainer fixtures
  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  const fixtureResults = await page.evaluate(async () => {
    const wcMod = await import('/app/src/services/webcontainer/webcontainerService.ts');
    const starters = await import('/app/src/services/templates/starters/builtinStarters.ts');
    const trust = await import('/app/src/services/webcontainer/runtimeTrust.ts');

    const decoder = new TextDecoder();
    const readAll = async (proc) => {
      let out = '';
      const reader = proc.output.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        out += typeof value === 'string' ? value : decoder.decode(value);
      }
      const exitCode = await proc.exit;
      return { out, exitCode };
    };

    const waitForReady = async (proc, needle, timeoutMs = 20000) => {
      let out = '';
      let matched = false;
      const reader = proc.output.getReader();
      const loop = (async () => {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          out += typeof value === 'string' ? value : decoder.decode(value);
          if (out.includes(needle)) {
            matched = true;
            break;
          }
        }
      })();
      await Promise.race([loop, new Promise((r) => setTimeout(r, timeoutMs))]);
      return { matched, out };
    };

    const writeFixtureDir = async (container, dir, templateId) => {
      const payload = starters.getBuiltinStarterPayload(templateId);
      if (!payload?.files) throw new Error(`Missing template payload: ${templateId}`);
      await container.fs.mkdir(dir, { recursive: true });
      for (const file of payload.files) {
        const full = `${dir}/${file.path}`;
        const slash = full.lastIndexOf('/');
        if (slash > 0) await container.fs.mkdir(full.slice(0, slash), { recursive: true });
        await container.fs.writeFile(full, file.content);
      }
    };

    trust.runtimeTrustRegistry.setTrust('mr07-fixtures', 'trusted', { userConsented: true });
    const container = await wcMod.webcontainerService.boot();

    const results = {};

    // Fixture A: vite-ts-starter (install, typecheck, build w/ sourcemap, preview HTTP fetch, stop)
    await writeFixtureDir(container, 'fx-vite', 'vite-ts-starter');
    const viteInstall = await readAll(await container.spawn('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: 'fx-vite' }));
    const viteTypecheck = await readAll(await container.spawn('npx', ['tsc', '--noEmit'], { cwd: 'fx-vite' }));
    const viteBuild = await readAll(await container.spawn('npm', ['run', 'build'], { cwd: 'fx-vite' }));
    const distEntries = await container.fs.readdir('fx-vite/dist/assets').catch(() => []);
    const hasSourceMap = distEntries.some((n) => n.endsWith('.map'));
    const vitePreview = await container.spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], { cwd: 'fx-vite' });
    const viteReady = await waitForReady(vitePreview, '4173');
    const viteFetch = await readAll(await container.spawn('node', ['-e', 'fetch("http://127.0.0.1:4173/").then(r=>r.text()).then(t=>console.log("VITE_HTML:"+t.slice(0,400)))']));
    vitePreview.kill();
    await vitePreview.exit.catch(() => {});
    results.viteTs = {
      installExit: viteInstall.exitCode,
      typecheckExit: viteTypecheck.exitCode,
      buildExit: viteBuild.exitCode,
      hasSourceMap,
      previewReady: viteReady.matched,
      previewHttpOk: viteFetch.out.includes('Vite TypeScript Starter'),
      previewSample: viteFetch.out.trim().slice(0, 200),
    };

    // Fixture B: hono-starter (install, test, start, HTTP fetch + middleware header, stop)
    await writeFixtureDir(container, 'fx-hono', 'hono-starter');
    const honoInstall = await readAll(await container.spawn('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: 'fx-hono' }));
    const honoTest = await readAll(await container.spawn('npm', ['test'], { cwd: 'fx-hono' }));
    const honoSrv = await container.spawn('node', ['src/server.js'], { cwd: 'fx-hono', env: { PORT: '3101' } });
    const honoReady = await waitForReady(honoSrv, '3101');
    const honoFetch = await readAll(await container.spawn('node', ['-e', 'fetch("http://127.0.0.1:3101/api/health").then(async r=>console.log("HONO:"+r.status+":"+r.headers.get("x-powered-by")+":"+await r.text()))']));
    honoSrv.kill();
    await honoSrv.exit.catch(() => {});
    results.hono = {
      installExit: honoInstall.exitCode,
      testExit: honoTest.exitCode,
      serverReady: honoReady.matched,
      httpOut: honoFetch.out.trim(),
    };

    // Fixture C: fastify-starter (install, test, start, HTTP fetch, stop)
    await writeFixtureDir(container, 'fx-fastify', 'fastify-starter');
    const fastInstall = await readAll(await container.spawn('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: 'fx-fastify' }));
    const fastTest = await readAll(await container.spawn('npm', ['test'], { cwd: 'fx-fastify' }));
    const fastSrv = await container.spawn('node', ['src/server.js'], { cwd: 'fx-fastify', env: { PORT: '3102' } });
    const fastReady = await waitForReady(fastSrv, '3102');
    const fastFetch = await readAll(await container.spawn('node', ['-e', 'fetch("http://127.0.0.1:3102/api/health").then(async r=>console.log("FASTIFY:"+r.status+":"+await r.text()))']));
    fastSrv.kill();
    await fastSrv.exit.catch(() => {});
    results.fastify = {
      installExit: fastInstall.exitCode,
      testExit: fastTest.exitCode,
      serverReady: fastReady.matched,
      httpOut: fastFetch.out.trim(),
    };

    return results;
  });

  console.log('[MR-07 Smoke] Fixtures:', JSON.stringify(fixtureResults, null, 2));

  assert.equal(fixtureResults.viteTs.installExit, 0, 'vite-ts npm install failed');
  assert.equal(fixtureResults.viteTs.typecheckExit, 0, 'vite-ts tsc --noEmit failed');
  assert.equal(fixtureResults.viteTs.buildExit, 0, 'vite-ts vite build failed');
  assert.equal(fixtureResults.viteTs.hasSourceMap, true, 'vite-ts build missing sourcemap');
  assert.equal(fixtureResults.viteTs.previewReady, true, 'vite-ts preview server did not start');
  assert.equal(fixtureResults.viteTs.previewHttpOk, true, 'vite-ts preview HTTP response invalid');

  assert.equal(fixtureResults.hono.installExit, 0, 'hono npm install failed');
  assert.equal(fixtureResults.hono.testExit, 0, 'hono test failed');
  assert.equal(fixtureResults.hono.serverReady, true, 'hono server did not start');
  assert.ok(fixtureResults.hono.httpOut.includes('HONO:200:hono-webcontainer:'), `hono HTTP check failed: ${fixtureResults.hono.httpOut}`);

  assert.equal(fixtureResults.fastify.installExit, 0, 'fastify npm install failed');
  assert.equal(fixtureResults.fastify.testExit, 0, 'fastify test failed');
  assert.equal(fixtureResults.fastify.serverReady, true, 'fastify server did not start');
  assert.ok(fixtureResults.fastify.httpOut.includes('FASTIFY:200:'), `fastify HTTP check failed: ${fixtureResults.fastify.httpOut}`);

  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log('PASS: MR-07 real-browser lazy TerminalTab & JS/TS ecosystem fixtures passed.');
} finally {
  await context?.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

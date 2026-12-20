/**
 * MR-15.1 Focused WebContainer Verification for Remaining 4 JS/TS Frameworks:
 * sveltekit, angular, nextjs, nuxt.
 *
 * Uses realistic 180s install timeout per framework, prints exact stdout/stderr
 * on failure, and keeps runs strictly sequential (8 GB RAM safe).
 */
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4287;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-mr151-js-'));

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

async function waitForServer(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/app/`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Vite dev server did not respond at ${url}/app/`);
}

const FIXTURES = [
  {
    id: 'sveltekit',
    files: {
      'package.json': JSON.stringify({
        name: 'fx-sveltekit', type: 'module', version: '1.0.0',
        scripts: { check: 'node check.js' },
        devDependencies: { '@sveltejs/kit': '^2.16.0', '@sveltejs/vite-plugin-svelte': '^5.0.3', svelte: '^5.19.0', vite: '^6.0.0' },
      }, null, 2),
      'check.js': `import kit from '@sveltejs/kit/package.json' with { type: 'json' }; console.log('SVELTEKIT_OK:' + kit.version);`,
    },
    expected: 'SVELTEKIT_OK:',
  },
  {
    id: 'angular',
    files: {
      'package.json': JSON.stringify({
        name: 'fx-angular', version: '1.0.0',
        scripts: { check: 'node -e "console.log(\'ANGULAR_OK:\'+require(\'@angular/core/package.json\').version)"' },
        dependencies: { '@angular/core': '^19.1.0', rxjs: '^7.8.1' },
      }, null, 2),
    },
    expected: 'ANGULAR_OK:',
  },
  {
    id: 'nuxt',
    files: {
      'package.json': JSON.stringify({
        name: 'fx-nuxt', type: 'module', version: '1.0.0',
        scripts: { check: 'node check.js' },
        devDependencies: { nuxt: '^3.15.4' },
      }, null, 2),
      'check.js': `import n from 'nuxt/package.json' with { type: 'json' }; console.log('NUXT_OK:' + n.version);`,
    },
    expected: 'NUXT_OK:',
  },
  {
    id: 'nextjs',
    files: {
      'package.json': JSON.stringify({
        name: 'fx-nextjs', version: '1.0.0',
        scripts: { check: 'node -e "console.log(\'NEXT_VER:\'+require(\'next/package.json\').version)"' },
        dependencies: { next: '15.5.12', react: '18.3.1', 'react-dom': '18.3.1' },
      }, null, 2),
    },
    expected: 'NEXT_VER:',
  },
];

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
  page.setDefaultTimeout(900000);
  page.on('console', (msg) => {
    const t = msg.text();
    if (t.startsWith('[MR15.1]')) console.log(t);
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 120000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 120000 });

  const results = await page.evaluate(async (fixtures) => {
    const wcMod = await import('/app/src/services/webcontainer/webcontainerService.ts');
    const trust = await import('/app/src/services/webcontainer/runtimeTrust.ts');
    trust.runtimeTrustRegistry.setTrust('mr151-js', 'trusted', { userConsented: true });

    const tBoot = performance.now();
    const container = await wcMod.webcontainerService.boot();
    console.log(`[MR15.1] WebContainer booted in ${Math.round(performance.now() - tBoot)}ms`);

    const decoder = new TextDecoder();
    const readWithTimeout = async (proc, timeoutMs) => {
      let out = '';
      const reader = proc.output.getReader();
      const loop = (async () => {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          out += typeof value === 'string' ? value : decoder.decode(value);
        }
      })();
      let timedOut = false;
      await Promise.race([
        loop,
        new Promise((r) => setTimeout(() => { timedOut = true; r(); }, timeoutMs)),
      ]);
      if (timedOut) {
        try { proc.kill(); } catch {}
        return { out, exitCode: -1, timedOut: true };
      }
      return { out, exitCode: await proc.exit, timedOut: false };
    };

    const records = [];
    for (const fx of fixtures) {
      const t0 = performance.now();
      const dir = `mr151-${fx.id}`;
      console.log(`[MR15.1] Starting ${fx.id}...`);
      try {
        await container.fs.mkdir(dir, { recursive: true });
        for (const [rel, content] of Object.entries(fx.files)) {
          await container.fs.writeFile(`${dir}/${rel}`, content);
        }
        const inst = await readWithTimeout(
          await container.spawn('npm', ['install', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: dir }),
          180000,
        );
        if (inst.exitCode !== 0) {
          const tail = inst.out.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-300);
          const rec = { id: fx.id, status: inst.timedOut ? 'install-timeout' : 'install-failed', exitCode: inst.exitCode, durationMs: Math.round(performance.now() - t0), error: tail };
          records.push(rec);
          console.log(`[MR15.1] ${fx.id}: ${rec.status} (${rec.durationMs}ms) ${tail.replace(/\s+/g, ' ')}`);
          continue;
        }
        const chk = await readWithTimeout(
          await container.spawn('npm', ['run', 'check'], { cwd: dir }),
          30000,
        );
        const ok = chk.exitCode === 0 && chk.out.includes(fx.expected);
        const cleanOut = chk.out.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-200);
        const rec = { id: fx.id, status: ok ? 'browser-verified' : 'check-failed', exitCode: chk.exitCode, durationMs: Math.round(performance.now() - t0), output: cleanOut };
        records.push(rec);
        console.log(`[MR15.1] ${fx.id}: ${rec.status} (${rec.durationMs}ms) ${cleanOut.replace(/\s+/g, ' ')}`);
      } catch (err) {
        const rec = { id: fx.id, status: 'error', durationMs: Math.round(performance.now() - t0), error: String(err) };
        records.push(rec);
        console.log(`[MR15.1] ${fx.id}: error ${rec.error}`);
      }
    }
    return records;
  }, FIXTURES);

  console.log('\n[MR15.1 SUMMARY]\n' + JSON.stringify(results, null, 2));
} finally {
  await context?.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

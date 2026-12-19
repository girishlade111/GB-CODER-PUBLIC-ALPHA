/**
 * MR-14 Sequential Performance & Resource Budget Measurement Suite.
 *
 * Measures real metrics on available hardware (never invents numbers):
 * - Passive IDE cold/warm load timing & JS heap estimate
 * - Zero unauthorized runtime boot on /app/ide
 * - Passive WorkspaceScanner + RuntimeResolver + CompatibilityMatrix latency
 * - CanonicalFileSyncCoordinator write/read sync latency
 * - Exact pinned WASM download footprint across MR-10 / MR-11 / MR-12 manifests
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const PORT = 4247;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr14-perf-'));
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr14-perf-chrome-'));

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
        name: 'stub-wc',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({ path: '@webcontainer/api', namespace: 'stub' }));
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

async function waitForServer(url, timeoutMs = 30000) {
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

let context;
let serverProc;
try {
  // 1. Node micro-benchmarks: passive scan, resolve, fs sync, manifest sizes
  const tBundleStart = performance.now();
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');
  const mr10 = await bundleAndImport('src/services/nativeRuntime/mr10Manifest.ts', 'mr10.mjs');
  const mr11 = await bundleAndImport('src/services/database/manifest.ts', 'mr11.mjs');
  const mr12 = await bundleAndImport('src/services/compiler/manifest.ts', 'mr12.mjs');
  const bundleMs = Math.round(performance.now() - tBundleStart);

  // Filesystem sync latency (50 writes + reads)
  const sync = new rt.CanonicalFileSyncCoordinator();
  const pid = 'mr14-perf-proj';
  const tSyncStart = performance.now();
  for (let i = 0; i < 50; i++) {
    await sync.writeFile({
      projectId: pid,
      path: `src/file_${i}.ts`,
      content: `export const v${i} = ${i};`,
      origin: 'editor',
    });
  }
  const filesAfter = sync.listFiles(pid);
  const syncWrite50Ms = Number((performance.now() - tSyncStart).toFixed(2));
  assert.equal(filesAfter.length, 50);

  // Passive WorkspaceScanner + RuntimeResolver latency
  const sampleFiles = filesAfter.map((f) => ({ path: f.path, content: f.content, language: 'typescript' }));
  sampleFiles.push({
    path: 'package.json',
    content: JSON.stringify({ name: 'perf', dependencies: { react: '^18.3.1' } }),
    language: 'json',
  });
  const tScanStart = performance.now();
  const scanRes = rt.WorkspaceScanner.scan({ projectId: pid, files: sampleFiles });
  rt.RuntimeResolver.resolveFromScan(scanRes, { registry: rt.defaultRuntimeRegistry });
  const scanResolveMs = Number((performance.now() - tScanStart).toFixed(2));

  // Declared pinned asset byte totals (exact manifest values)
  const downloadBytes = {
    micropythonWasm: mr10.MICROPYTHON_ESM_BYTES + mr10.MICROPYTHON_WASM_BYTES,
    micropythonUlabWasm: mr10.MICROPYTHON_ULAB_WASM_BYTES,
    quickjsSyncWasm: mr10.QUICKJS_SYNC_WASM_BYTES,
    quickjsAsyncWasm: mr10.QUICKJS_ASYNC_WASM_BYTES,
    wasmoonWasm: mr10.WASMOON_WASM_BYTES,
    fengariUmd: mr10.FENGARI_UMD_BYTES,
    webrCore: mr10.WEBR_ESM_BYTES + mr10.WEBR_WASM_BYTES,
    swiProlog: mr10.SWIPL_WASM_BYTES + mr10.SWIPL_DATA_BYTES,
    wasmerSdkWasm: mr10.WASMER_WASM_BYTES,
    sqliteWasm: mr11.SQLITE_ESM_BYTES + mr11.SQLITE_WASM_BYTES,
    pglite: mr11.PGLITE_WASM_BYTES + mr11.PGLITE_DATA_BYTES,
    duckdbWasm: mr11.DUCKDB_WASM_BYTES + mr11.DUCKDB_WORKER_BYTES,
    assemblyscript: mr12.ASSEMBLYSCRIPT_ASC_BYTES + mr12.ASSEMBLYSCRIPT_CORE_BYTES,
    wabt: mr12.WABT_INDEX_BYTES,
    clangWasmLoader: mr12.CLANG_WASM_GLOBAL_BYTES + mr12.CLANG_WASM_TOOLCHAIN_BYTES,
  };

  // 2. Real browser cold/warm IDE startup & memory + zero unauthorized boot
  serverProc = spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: 'ignore', env: { ...process.env } },
  );
  await waitForServer(BASE_URL);

  context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ['--enable-features=SharedArrayBuffer', '--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(60000);

  const measureNav = async () => {
    const t0 = performance.now();
    await page.goto(`${BASE_URL}/app/ide`, { waitUntil: 'commit', timeout: 120000 });
    await page.waitForLoadState('domcontentloaded', { timeout: 120000 });
    await page.locator('[data-testid="activity-bar-runtimes"]').waitFor({ state: 'visible', timeout: 60000 });
    const readyMs = Math.round(performance.now() - t0);
    const snap = await page.evaluate(async () => {
      const wcMod = await import('/app/src/services/webcontainer/webcontainerService.ts');
      const rtMod = await import('/app/src/services/runtime/index.ts');
      const mem = performance.memory
        ? {
            usedHeapMb: Number((performance.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2)),
            totalHeapMb: Number((performance.memory.totalJSHeapSize / (1024 * 1024)).toFixed(2)),
          }
        : null;
      return {
        crossOriginIsolated: window.crossOriginIsolated,
        wcStatus: wcMod.webcontainerService.getState().status,
        wcBooted: Boolean(wcMod.webcontainerService.getInstance?.()),
        supervisorSessions: rtMod.defaultRuntimeSupervisor.listSessions().length,
        memory: mem,
      };
    });
    return { readyMs, ...snap };
  };

  const cold = await measureNav();
  const warm = await measureNav();

  assert.equal(cold.crossOriginIsolated, true, 'COOP/COEP required');
  assert.equal(cold.wcBooted, false, 'Cold IDE load must boot zero WebContainers');
  assert.equal(cold.supervisorSessions, 0, 'Cold IDE load must create zero supervisor sessions');
  assert.equal(warm.wcBooted, false, 'Warm IDE load must boot zero WebContainers');

  const report = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    browser: context.browser()?.version() || 'chromium',
    microBenchmarks: {
      bundleManifestsMs: bundleMs,
      fsSync50FilesMs: syncWrite50Ms,
      passiveScanAndResolveMs: scanResolveMs,
    },
    ideStartup: {
      cold,
      warm,
    },
    pinnedAssetBytes: downloadBytes,
    totalDeclaredManifestBytes: Object.values(downloadBytes).reduce((a, b) => a + b, 0),
    unauthorizedBootVerified: true,
  };

  fs.mkdirSync(path.join(ROOT, 'reports'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'reports/mr14-performance.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await context?.close().catch(() => {});
  stopProc(serverProc);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

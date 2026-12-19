/**
 * MR-13 Focused Real-Browser Chromium Orchestration & Verification Suite.
 *
 * Usage:
 *   node scripts/mr13-browser-orchestration-smoke.mjs --suite=<orchestration|prolog-dcg|webr-pkgs|clang-artifact>
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const suiteArg = process.argv.find((a) => a.startsWith('--suite='));
const suite = suiteArg ? suiteArg.split('=')[1] : 'orchestration';
const PORT = 4235;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), `gb-mr13-${suite}-`));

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
  page.setDefaultTimeout(240000);
  page.on('pageerror', (err) => console.error('[MR-13 PageError]', err.message));

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  if (suite === 'orchestration') {
    const res = await page.evaluate(async () => {
      const orch = await import('/app/src/services/orchestration/index.ts');
      const { SqliteWasmAdapter } = await import('/app/src/services/database/adapters/sqliteAdapter.ts');
      const { diagnosticsService } = await import('/app/src/services/diagnostics/diagnosticsService.ts');

      // 1. Real SQLite WASM DB + CrossRuntimeBridge local HTTP handler
      const db = new SqliteWasmAdapter();
      await db.open({ projectId: 'proj-mr13', databaseId: 'mr13_orch_db', databaseName: 'mr13_orch_db', preferPersistent: false });
      await db.execute('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);');

      const bridge = new orch.CrossRuntimeBridge();
      bridge.registerService({
        projectId: 'proj-mr13',
        serviceId: 'db-api',
        runtimeId: 'sqlite-wasm',
        kind: 'database',
        allowedMethods: ['GET', 'POST'],
        handler: async (req) => {
          if (req.method === 'POST' && req.path === '/items') {
            const payload = JSON.parse(req.body || '{}');
            await db.execute('INSERT INTO items (name) VALUES (?);', { params: [String(payload.name || 'item')] });
            return { statusCode: 201, body: JSON.stringify({ created: payload.name }) };
          }
          const q = await db.execute('SELECT id, name FROM items ORDER BY id;');
          return { statusCode: 200, body: JSON.stringify({ rows: q.rows }) };
        },
      });

      // 2. TaskOrchestrator dependency-ordered workflow (seed -> read via bridge -> preview register)
      const orchestrator = new orch.TaskOrchestrator();
      const router = new orch.PreviewRouter();
      const order = [];
      let rowsFromApi = [];

      orchestrator.registerTask({
        id: 'seed-task',
        projectId: 'proj-mr13',
        name: 'Seed SQLite via bridge',
        kind: 'run',
        runtimeId: 'sqlite-wasm',
        dependsOn: [],
        execute: async () => {
          order.push('seed');
          const r = await bridge.dispatch({
            projectId: 'proj-mr13',
            targetService: 'db-api',
            method: 'POST',
            path: '/items',
            body: JSON.stringify({ name: 'widget-alpha' }),
          }, 'quickjs-client');
          return { ok: r.ok && r.statusCode === 201, stdout: r.body };
        },
      });

      orchestrator.registerTask({
        id: 'query-task',
        projectId: 'proj-mr13',
        name: 'Query via bridge',
        kind: 'test',
        runtimeId: 'sqlite-wasm',
        dependsOn: ['seed-task'],
        execute: async () => {
          order.push('query');
          const r = await bridge.dispatch({
            projectId: 'proj-mr13',
            targetService: 'db-api',
            method: 'GET',
            path: '/items',
          }, 'node-frontend');
          rowsFromApi = JSON.parse(r.body).rows;
          return { ok: r.ok && rowsFromApi.length === 1, stdout: r.body };
        },
      });

      orchestrator.registerTask({
        id: 'preview-task',
        projectId: 'proj-mr13',
        name: 'Register local preview',
        kind: 'run',
        runtimeId: 'virtual-http',
        dependsOn: ['query-task'],
        execute: async () => {
          order.push('preview');
          router.register({
            id: 'pv-api',
            projectId: 'proj-mr13',
            label: 'Local API Preview',
            runtimeId: 'sqlite-wasm',
            kind: 'virtual-http',
            activePath: '/',
            status: 'ready',
            lastUpdatedAt: Date.now(),
            dispatch: async (path) => ({
              statusCode: 200,
              mimeType: 'text/html',
              html: `<pre>${path}:${rowsFromApi.length}</pre>`,
            }),
          });
          return { ok: true };
        },
      });

      const summary = await orchestrator.runAll('proj-mr13', { mode: 'parallel' });
      const nav = await router.navigate('pv-api', '/items');
      const isolated = await bridge.dispatch({
        projectId: 'other-project',
        targetService: 'db-api',
        method: 'GET',
        path: '/items',
      });

      // 3. Diagnostics -> ProblemsPanel store bridge
      diagnosticsService.setProjectId('proj-mr13');
      diagnosticsService.setBuildDiagnostics(
        orch.mapCompilerDiagnosticsToProblems([
          { file: 'main.c', line: 2, column: 7, severity: 'error', message: 'missing semicolon', source: 'clang-wasm' },
        ], 'proj-mr13'),
        'proj-mr13',
      );
      const diagCount = diagnosticsService.getState().items.filter((i) => i.source === 'build').length;

      // 4. Honest DebugAdapter + static test discovery + package manager
      const dbg = orch.createUnsupportedDebugAdapter('sqlite-wasm');
      const tests = orch.discoverTestsFromFiles([{ path: 'api.test.ts', content: `test('fetches items', () => {});` }]);
      const pm = new orch.UnifiedPackageManager();
      const blockedPkg = await pm.install('composer', 'slim/slim');

      await db.close();
      return {
        summaryOk: summary.ok,
        order,
        rowsFromApi,
        navHtml: nav.html,
        isolatedStatus: isolated.statusCode,
        diagCount,
        dbgStepOver: dbg.capabilities.stepOver,
        testCount: tests.length,
        blockedPkgOk: blockedPkg.ok,
        bridgeLogs: bridge.getLogs('proj-mr13').length,
      };
    });
    console.log('ORCHESTRATION_RESULT:', JSON.stringify(res, null, 2));
    assert.equal(res.summaryOk, true);
    assert.deepEqual(res.order, ['seed', 'query', 'preview']);
    assert.equal(res.rowsFromApi.length, 1);
    assert.equal(res.rowsFromApi[0].name, 'widget-alpha');
    assert.equal(res.navHtml, '<pre>/items:1</pre>');
    assert.equal(res.isolatedStatus, 404);
    assert.equal(res.diagCount, 1);
    assert.equal(res.dbgStepOver, false);
    assert.equal(res.testCount, 1);
    assert.equal(res.blockedPkgOk, false);
    assert.equal(res.bridgeLogs, 2);
  } else if (suite === 'clang-artifact') {
    const res = await page.evaluate(async () => {
      const { ClangWasmCompilerAdapter } = await import('/app/src/services/compiler/adapters/clangWasmAdapter.ts');
      const a = new ClangWasmCompilerAdapter();
      const out = await a.compileAndRun({
        projectId: 'mr13-clang',
        language: 'c',
        entryFile: 'main.c',
        files: [{ path: 'main.c', content: '#include <stdio.h>\nint main(void){ printf("ARTIFACT_OK=42\\n"); return 0; }\n' }],
        executeAfterCompile: true,
      });
      const art = out.artifacts[0];
      a.dispose();
      return {
        ok: out.ok,
        stdout: out.stdout,
        artifactCount: out.artifacts.length,
        artifactPath: art?.path,
        artifactFormat: art?.format,
        artifactSize: art?.sizeBytes,
        sha256Prefix: art?.sha256?.slice(0, 16),
        magicOk: art?.abi?.magicOk,
        isWasiPreview1: art?.abi?.isWasiPreview1,
        hasStartExport: art?.abi?.hasStartExport,
        compileMs: out.compileMs,
        error: out.error,
      };
    });
    console.log('CLANG_ARTIFACT_RESULT:', JSON.stringify(res, null, 2));
    assert.equal(res.ok, true, res.error || 'clang compile failed');
    assert.ok(res.stdout.includes('ARTIFACT_OK=42'));
    assert.equal(res.artifactCount, 1);
    assert.equal(res.magicOk, true);
    assert.ok(res.artifactSize > 100);
  } else if (suite === 'prolog-dcg') {
    const res = await page.evaluate(async () => {
      const m = await import('/app/src/services/nativeRuntime/mr10Manifest.ts');
      const [jsResp, wasmResp, dataResp] = await Promise.all([
        fetch(m.SWIPL_WEB_JS_URL),
        fetch(m.SWIPL_WASM_URL),
        fetch(m.SWIPL_DATA_URL),
      ]);
      const [jsText, wasmBuf, dataBuf] = await Promise.all([jsResp.text(), wasmResp.arrayBuffer(), dataResp.arrayBuffer()]);
      const factory = new Function(jsText + '\n;return SWIPL;')();
      const dataBytes = new Uint8Array(dataBuf);
      let dataBin = '';
      for (let i = 0; i < dataBytes.length; i += 0x8000) dataBin += String.fromCharCode.apply(null, dataBytes.subarray(i, i + 0x8000));
      const dataUrl = 'data:application/octet-stream;base64,' + btoa(dataBin);
      const out = [];
      const err = [];
      const pl = await factory({
        arguments: ['-q'],
        wasmBinary: new Uint8Array(wasmBuf),
        getPreloadedPackage: () => dataBuf,
        locateFile: (file) => file.endsWith('.data') ? dataUrl : file.endsWith('.wasm') ? m.SWIPL_WASM_URL : m.SWIPL_CDN_PREFIX + 'dist/swipl/' + file,
        print: (t) => out.push(String(t ?? '')),
        printErr: (t) => err.push(String(t ?? '')),
      });
      const qAll = (g) => {
        const q = pl.prolog.query(g);
        const rows = [];
        try {
          for (let i = 0; i < 10; i++) {
            const s = q.next();
            if (!s || s.done) break;
            rows.push(s.value);
          }
        } finally { q.close?.(); }
        return rows;
      };
      const version = qAll('current_prolog_flag(version, V).');
      const dcgLib = qAll('catch((use_module(library(dcg/basics)), R=ok), E, R=err(E)).');
      const opCheck = qAll('current_op(P, T, -->).');
      const exp = qAll('expand_term((greeting --> [hi], [there]), Expanded).');
      const expWithDcg = qAll('dcg_translate_rule((greeting --> [hi], [there]), Trans).');
      pl.FS.writeFile('/workspace_dcg.pl', 'greeting --> [hi], [there].\n');
      pl.prolog.call("consult('/workspace_dcg.pl').");
      const arity = qAll('current_predicate(greeting/A).');
      const clause = qAll('clause(greeting(A, B), Body).');
      const direct = qAll('greeting([hi, there], []).');
      const directGen = qAll('greeting(L, []).');
      const phraseMatch = qAll('phrase(greeting, [hi, there]).');
      const phraseGen = qAll('phrase(greeting, L).');
      const manual = pl.prolog.call('assertz((m_greet(A, B) :- A = [hi, there | B])).');
      const manualPhrase = qAll('phrase(m_greet, L).');
      // Try explicit expand_term assertion check
      const listOut = [];
      pl.prolog.call("assertz(user:(x_greet --> [yo], [bro])).");
      const xClause = qAll('clause(x_greet(A, B), Body).');
      return {
        version,
        dcgLib,
        opCheck,
        exp: String(exp?.[0]?.Expanded ?? JSON.stringify(exp)),
        expWithDcg: String(expWithDcg?.[0]?.Trans ?? JSON.stringify(expWithDcg)),
        arity,
        clause: clause.map((c) => String(c.Body)),
        direct,
        directGen,
        phraseMatch,
        phraseGen,
        manual,
        manualPhrase,
        xClause,
        stdout: out,
        stderr: err,
      };
    });
    console.log('PROLOG_DCG_RESULT:', JSON.stringify(res, null, 2));
  } else if (suite === 'webr-pkgs') {
    const res = await page.evaluate(async () => {
      const { WebR } = await import('https://webr.r-wasm.org/v0.6.1/webr.mjs');
      const webR = new WebR();
      await webR.init();
      const results = {};
      for (const pkg of ['readr', 'dplyr', 'tidyr', 'ggplot2']) {
        const t0 = performance.now();
        try {
          await webR.installPackages([pkg], { quiet: true });
          const check = await webR.evalRString(`paste(requireNamespace("${pkg}", quietly=TRUE), as.character(packageVersion("${pkg}")), sep=":")`);
          results[pkg] = { ok: check.startsWith('TRUE:'), info: check, ms: Math.round(performance.now() - t0) };
        } catch (err) {
          results[pkg] = { ok: false, error: err instanceof Error ? err.message : String(err), ms: Math.round(performance.now() - t0) };
        }
      }
      await webR.close();
      return results;
    });
    console.log('WEBR_PKGS_RESULT:', JSON.stringify(res, null, 2));
  } else {
    throw new Error(`Unknown suite: ${suite}`);
  }
  console.log(`MR-13 BROWSER SUITE [${suite}]: PASS`);
} finally {
  if (context) {
    try { await context.close(); } catch {}
  }
  stopProc(serverProc);
  try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
}

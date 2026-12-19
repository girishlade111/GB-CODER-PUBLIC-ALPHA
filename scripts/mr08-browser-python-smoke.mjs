/**
 * MR-08 Focused Real-Browser Python & Scientific Ecosystem Smoke Test
 *
 * Verifies in headless Chromium against Vite dev server (127.0.0.1, COOP/COEP)
 * inside PyodideWorkerAdapter's opaque-origin sandboxed Web Worker:
 * 1. Multi-file imports, sys.argv, stdin, cwd, stdout/stderr, traceback & exitCode.
 * 2. Persistent REPL/notebook cell state & reset isolation.
 * 3. Prebuilt scientific package installation (numpy, pandas, scipy, matplotlib,
 *    scikit-learn, sympy, networkx, pytest) + rejection of torch/psycopg2/flask
 *    before download.
 * 4. Scientific calculations, CSV DataFrame inspection, and Matplotlib PNG plot capture.
 * 5. Targeted pytest discovery & execution with structured pass/fail summary.
 * 6. In-process WSGI (PEP 3333) and ASGI (3.0) GET/POST handler preview (zero sockets).
 * 7. Cancellation of infinite loop & recovery on next run.
 * 8. File sync & deletion pruning.
 */
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const PORT = 4218;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const userDataDir = mkdtempSync(join(tmpdir(), 'gb-mr08-smoke-'));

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
  const pageErrors = [];
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
    console.error('[MR-08 Smoke PageError]', err.message);
  });

  await page.goto(`${BASE_URL}/app/`, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60000 });

  const results = await page.evaluate(async () => {
    const { PyodideWorkerAdapter } = await import('/app/src/services/nativeRuntime/adapters/pyodideWorkerAdapter.ts');
    const starters = await import('/app/src/services/templates/starters/builtinStarters.ts');

    const logs = [];
    const onLog = (e) => logs.push(e);
    const adapter = new PyodideWorkerAdapter();

    const baseFiles = [
      { path: 'pkg/helper.py', content: 'def greet(n): return f"hello:{n}"\n', language: 'python' },
      {
        path: 'app_cli.py',
        content: [
          'import json, os, sys',
          'from pkg.helper import greet',
          'stdin_val = sys.stdin.read().strip()',
          'print(json.dumps({"greet": greet(sys.argv[1]), "stdin": stdin_val, "cwd": os.getcwd(), "env": os.environ.get("APP_MODE", "")}))',
        ].join('\n'),
        language: 'python',
      },
      {
        path: 'fail.py',
        content: 'raise ValueError("expected-boom")\n',
        language: 'python',
      },
      {
        path: 'loop.py',
        content: 'while True:\n    pass\n',
        language: 'python',
      },
      {
        path: 'temp_del.py',
        content: 'print("exists")\n',
        language: 'python',
      },
    ];

    await adapter.init(baseFiles, onLog);

    // 1. Multi-file + argv + stdin + cwd + env
    const cliRes = await adapter.execute({
      entryFile: 'app_cli.py',
      mode: 'script',
      args: ['world'],
      stdin: 'pipe-data',
      cwd: 'pkg',
      env: { APP_MODE: 'mr08', SECRET_TOKEN: 'must-be-stripped' },
    }, onLog);

    // 2. Error traceback + exitCode
    const failRes = await adapter.execute({ entryFile: 'fail.py', mode: 'script' }, onLog);

    // 3. REPL / notebook persistent cell state
    const cell1 = await adapter.execute({ mode: 'cell', code: 'x = 41' }, onLog);
    const cell2 = await adapter.execute({ mode: 'cell', code: 'x + 1' }, onLog);

    // 4. File sync & deletion pruning
    await adapter.syncFiles(baseFiles.filter((f) => f.path !== 'temp_del.py'), true);
    const delRes = await adapter.execute({ entryFile: 'temp_del.py', mode: 'script' }, onLog);

    // 5. WSGI & ASGI local request handler dispatch (zero sockets)
    const wsgiFiles = starters.getBuiltinStarterPayload('python-wsgi-starter').files.map((f) => ({
      ...f,
      language: f.path.endsWith('.py') ? 'python' : 'markdown',
    }));
    const wsgiHtml = await adapter.execute({
      entryFile: 'app.py',
      mode: 'wsgi',
      requestPath: '/demo',
      method: 'GET',
      _files: wsgiFiles,
    }, onLog);
    const wsgiJson = await adapter.execute({
      entryFile: 'app.py',
      mode: 'wsgi',
      requestPath: '/api/health',
      method: 'GET',
      _files: wsgiFiles,
    }, onLog);

    const asgiFiles = starters.getBuiltinStarterPayload('python-asgi-starter').files.map((f) => ({
      ...f,
      language: f.path.endsWith('.py') ? 'python' : 'markdown',
    }));
    const asgiJson = await adapter.execute({
      entryFile: 'app.py',
      mode: 'asgi',
      requestPath: '/api/health',
      method: 'GET',
      _files: asgiFiles,
    }, onLog);

    // 6. Package manager: reject torch/psycopg2/flask BEFORE download + install scientific suite
    const pkgRes = await adapter.installPackages([
      'torch',
      'psycopg2',
      'flask',
      'numpy',
      'pandas',
      'scipy',
      'matplotlib',
      'scikit-learn',
      'sympy',
      'networkx',
      'pytest',
    ], onLog);
    const listedPkgs = await adapter.listPackages();

    // 7. Scientific starter execution (CSV DataFrame, NumPy, SciPy, sklearn, SymPy, NetworkX, Matplotlib PNG!)
    const sciFiles = starters.getBuiltinStarterPayload('python-scientific-starter').files.map((f) => ({
      ...f,
      language: f.path.endsWith('.py') ? 'python' : 'text',
    }));
    await adapter.syncFiles(sciFiles, false);
    const sciRes = await adapter.execute({ entryFile: 'analysis.py', mode: 'script' }, onLog);
    const dsSummary = await adapter.inspectDataset('data/sample.csv');

    // 8. Targeted pytest execution
    const pytestRes = await adapter.execute({ mode: 'pytest', pytestArgs: ['test_analysis.py', '-q'] }, onLog);

    // 9. Remove package tracking
    const removeRes = await adapter.removePackage('networkx');

    // 10. Cancellation & recovery
    const loopPromise = adapter.execute({ entryFile: 'loop.py', mode: 'script', _files: baseFiles }, onLog);
    await new Promise((r) => setTimeout(r, 300));
    adapter.cancel(onLog);
    const cancelRes = await loopPromise;

    await adapter.reset(baseFiles, onLog);
    const recovered = await adapter.execute({ mode: 'cell', code: '6 * 7' }, onLog);
    adapter.dispose();

    return {
      cli: { ok: cliRes.ok, stdout: cliRes.stdout, exitCode: cliRes.exitCode },
      fail: { ok: failRes.ok, exitCode: failRes.exitCode, hasTraceback: failRes.stderr.includes('expected-boom') },
      cell: { c1Ok: cell1.ok, c2Expr: cell2.cellExpressionResult },
      delPruned: { ok: delRes.ok, err: delRes.stderr },
      wsgi: { htmlStatus: wsgiHtml.statusCode, hasHtml: Boolean(wsgiHtml.html?.includes('Python WSGI Handler')), jsonStatus: wsgiJson.statusCode, jsonBody: wsgiJson.stdout },
      asgi: { jsonStatus: asgiJson.statusCode, jsonBody: asgiJson.stdout },
      packages: {
        installed: pkgRes.installed,
        rejectedNames: pkgRes.rejected.map((r) => `${r.name}:${r.status}`),
        errors: pkgRes.errors,
        listedCount: listedPkgs.length,
      },
      scientific: {
        ok: sciRes.ok,
        stdout: sciRes.stdout,
        stderr: sciRes.stderr,
        plotCount: (sciRes.plotImages || []).length,
        firstPlotPrefix: (sciRes.plotImages?.[0]?.dataBase64 || '').slice(0, 16),
      },
      dataset: dsSummary,
      pytest: { ok: pytestRes.ok, exitCode: pytestRes.exitCode, summary: pytestRes.pytestSummary, stdout: pytestRes.stdout },
      removed: removeRes,
      cancel: { ok: cancelRes.ok, err: cancelRes.stderr },
      recovered: { ok: recovered.ok, expr: recovered.cellExpressionResult },
    };
  });

  console.log('[MR-08 Smoke] Results:', JSON.stringify(results, null, 2));

  assert.equal(results.cli.ok, true, `CLI failed: ${results.cli.stdout}`);
  const cliJson = JSON.parse(results.cli.stdout);
  assert.equal(cliJson.greet, 'hello:world');
  assert.equal(cliJson.stdin, 'pipe-data');
  assert.equal(cliJson.cwd, '/workspace/pkg');
  assert.equal(cliJson.env, 'mr08');

  assert.equal(results.fail.ok, false);
  assert.equal(results.fail.hasTraceback, true);

  assert.equal(results.cell.c1Ok, true);
  assert.equal(results.cell.c2Expr, '42');

  assert.equal(results.delPruned.ok, false, 'Deleted file must not execute after pruneRemoved sync');

  assert.equal(results.wsgi.htmlStatus, 200);
  assert.equal(results.wsgi.hasHtml, true);
  assert.equal(results.wsgi.jsonStatus, 200);
  assert.ok(results.wsgi.jsonBody.includes('"mode": "wsgi"'));

  assert.equal(results.asgi.jsonStatus, 200);
  assert.ok(results.asgi.jsonBody.includes('"mode": "asgi"'));

  assert.ok(results.packages.rejectedNames.includes('torch:incompatible-native'));
  assert.ok(results.packages.rejectedNames.includes('psycopg2:incompatible-native'));
  assert.ok(results.packages.rejectedNames.includes('flask:pypi-blocked'));
  assert.equal(results.packages.errors.length, 0, `Unexpected pkg errors: ${JSON.stringify(results.packages.errors)}`);
  assert.ok(results.packages.installed.includes('numpy'));
  assert.ok(results.packages.installed.includes('scikit-learn'));
  assert.ok(results.packages.installed.includes('pytest'));

  assert.equal(results.scientific.ok, true, `Scientific run failed: ${results.scientific.stderr}`);
  const sciJson = JSON.parse(results.scientific.stdout);
  assert.equal(sciJson.rows, 5);
  assert.ok(sciJson.sympy_deriv.includes('3*x**2'));
  assert.equal(results.scientific.plotCount, 1, 'Expected 1 captured Matplotlib PNG plot');
  assert.ok(results.scientific.firstPlotPrefix.startsWith('iVBOR'), 'Plot must be valid PNG base64');

  assert.equal(results.dataset.rowCount, 5);
  assert.deepEqual(results.dataset.columns, ['x', 'y']);

  assert.equal(results.pytest.ok, true, `pytest failed: ${results.pytest.stdout}`);
  assert.equal(results.pytest.summary.passed, 1);

  assert.equal(results.removed.removed, 'networkx');

  assert.equal(results.cancel.ok, false);
  assert.equal(results.recovered.ok, true);
  assert.equal(results.recovered.expr, '42');
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join('; ')}`);

  console.log('PASS: MR-08 real-browser Python & scientific ecosystem smoke passed.');
} finally {
  await context?.close().catch(() => {});
  stopProc(serverProc);
  rmSync(userDataDir, { recursive: true, force: true });
}

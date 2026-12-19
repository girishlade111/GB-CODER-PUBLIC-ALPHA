/**
 * MR-08 Targeted Unit & Static Verification Suite:
 * Advanced Python & Scientific Development
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr08-tests-'));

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
  const pyEco = await bundleAndImport('src/services/nativeRuntime/pythonEcosystem.ts', 'pyEco.mjs');
  const starters = await bundleAndImport('src/services/templates/starters/builtinStarters.ts', 'starters.mjs');
  const catalog = await bundleAndImport('src/services/templates/templateCatalogData.ts', 'catalog.mjs');
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');

  await test('T01: All 8 requested scientific/testing packages are pinned with SHA-256 in Pyodide 0.27.8 metadata', () => {
    const required = ['numpy', 'pandas', 'scipy', 'matplotlib', 'scikit-learn', 'sympy', 'networkx', 'pytest'];
    for (const pkg of required) {
      const info = pyEco.PYODIDE_0278_PACKAGES[pkg];
      assert.ok(info, `Missing ${pkg} in PYODIDE_0278_PACKAGES`);
      assert.match(info.version, /^\d+\.\d+\.\d+/);
      assert.match(info.sha256, /^[0-9a-f]{64}$/, `Invalid SHA-256 for ${pkg}`);
    }
    assert.equal(pyEco.PYODIDE_VERSION, '0.27.8');
  });

  await test('T02: requirements.txt and pyproject.toml parsing classifies prebuilt, native-rejected, and pypi-blocked deps', () => {
    const parsed = pyEco.parsePythonDependencies([
      {
        path: 'requirements.txt',
        language: 'text',
        content: 'numpy==2.0.2\nsklearn>=1.5\ntorch==2.4.0\nflask==3.0.0\n# comment\n',
      },
      {
        path: 'pyproject.toml',
        language: 'toml',
        content: '[project]\nname = "demo"\ndependencies = [\n  "pandas==2.2.3",\n  "psycopg2-binary>=2.9",\n  "fastapi>=0.115",\n]\n',
      },
    ]);
    const byName = new Map(parsed.map((d) => [d.normalizedName, d]));
    assert.equal(byName.get('numpy')?.status, 'prebuilt');
    assert.equal(byName.get('scikit-learn')?.status, 'prebuilt');
    assert.equal(byName.get('pandas')?.status, 'prebuilt');
    assert.equal(byName.get('torch')?.status, 'incompatible-native');
    assert.equal(byName.get('psycopg2-binary')?.status, 'incompatible-native');
    assert.equal(byName.get('flask')?.status, 'pypi-blocked');
    assert.equal(byName.get('fastapi')?.status, 'pypi-blocked');
  });

  await test('T03: Flask, Django, and FastAPI matrix truthfully marks lockfile absence & zero socket support', () => {
    const byId = new Map(pyEco.PYTHON_WEB_FRAMEWORK_MATRIX.map((m) => [m.framework, m]));
    assert.equal(byId.get('wsgi-stdlib')?.status, 'supported');
    assert.equal(byId.get('asgi-stdlib')?.status, 'supported');
    for (const fw of ['flask', 'fastapi', 'django']) {
      const entry = byId.get(fw);
      assert.ok(entry, `Missing ${fw}`);
      assert.equal(entry.inPyodide0278Lockfile, false);
      assert.equal(entry.socketServerSupported, false);
    }
    assert.deepEqual(byId.get('fastapi').prebuiltDependencies, ['pydantic', 'pydantic-core']);
  });

  await test('T04: Python traceback diagnostics and pytest summary parsing', () => {
    assert.equal(pyEco.diagnosePythonOutput("ModuleNotFoundError: No module named 'torch'")?.category, 'native_wheel_unsupported');
    assert.equal(pyEco.diagnosePythonOutput("ModuleNotFoundError: No module named 'numpy'")?.category, 'module_not_found');
    assert.equal(pyEco.diagnosePythonOutput("SyntaxError: invalid syntax")?.category, 'syntax_error');
    assert.equal(pyEco.diagnosePythonOutput("OSError: [Errno 138] socket not supported")?.category, 'socket_unsupported');
    assert.equal(pyEco.diagnosePythonOutput("FAILED tests/test_a.py::test_x")?.category, 'pytest_failure');
    assert.equal(pyEco.diagnosePythonOutput("Traceback (most recent call last):\n  File 'a.py'\nValueError: bad")?.category, 'runtime_error');
    assert.deepEqual(pyEco.parsePytestSummary('3 passed, 1 failed, 1 skipped in 0.42s'), {
      passed: 3, failed: 1, errors: 0, skipped: 1,
    });
  });

  await test('T05: Passive pytest file discovery finds test_*.py and *_test.py only', () => {
    const found = pyEco.discoverPythonTestFiles([
      { path: 'src/calc.py', language: 'python', content: '' },
      { path: 'tests/test_calc.py', language: 'python', content: '' },
      { path: 'mod_test.py', language: 'python', content: '' },
      { path: 'README.md', language: 'markdown', content: '' },
    ]);
    assert.deepEqual(found, ['mod_test.py', 'tests/test_calc.py']);
  });

  await test('T06: New Python builtin starters are lazy (autoStart: false) and version-pinned', () => {
    for (const id of ['python-scientific-starter', 'python-pytest-starter', 'python-wsgi-starter', 'python-asgi-starter']) {
      const entry = catalog.BUILTIN_REGISTRY_ENTRIES.find((e) => e.descriptor.id === id);
      assert.ok(entry, `Missing catalog entry ${id}`);
      assert.equal(entry.descriptor.startupConfig.autoStart, false, `${id} must remain lazy`);
      assert.equal(entry.descriptor.startupConfig.autoInstall, false, `${id} must not auto-install`);
      const payload = starters.getBuiltinStarterPayload(id);
      assert.ok(payload?.files?.length >= 2, `Missing files for ${id}`);
      for (const [k, v] of Object.entries(entry.descriptor.dependencies || {})) {
        assert.match(v, /^\d+\.\d+\.\d+$/, `Expected exact pin for ${k} in ${id}, got ${v}`);
      }
    }
  });

  await test('T07: PyodideWorkerAdapter preserves strict pinned CDN origin and zero cloud fallback', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/services/nativeRuntime/adapters/pyodideWorkerAdapter.ts'), 'utf8');
    assert.ok(src.includes('buildWorkerSecurityPreamble([PYODIDE_BASE_URL])'));
    assert.ok(!src.includes('https://pypi.org'));
    assert.ok(!src.includes('e2b.dev'));
    assert.ok(src.includes('sanitizeNativeEntryPath'));
    assert.ok(src.includes('sanitizePythonEnv'));
    assert.ok(!src.includes('nonlocal _recv_done'), 'Top-level nonlocal bug must stay fixed');
  });

  await test('T08: RuntimeRegistry reflects expanded Pyodide capabilities with honest experimental status', () => {
    const desc = rt.defaultRuntimeRegistry.get('pyodide');
    assert.ok(desc);
    assert.equal(desc.version, '0.27.8');
    assert.equal(desc.capabilities.language.repl, true);
    assert.equal(desc.capabilities.tooling.testing, true);
    assert.equal(desc.capabilities.framework.htmlPreview, true);
    assert.ok(desc.capabilities.framework.frameworks.includes('wsgi-stdlib'));
    assert.ok(desc.capabilities.framework.frameworks.includes('asgi-stdlib'));
  });

  console.log(`\nALL ${passed}/${passed} MR-08 targeted tests passed.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

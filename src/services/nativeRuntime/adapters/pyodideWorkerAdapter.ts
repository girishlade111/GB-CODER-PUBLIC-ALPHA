import type { ProjectFile } from '../../../types/files';
import {
  PYODIDE_0278_PACKAGES,
  PYODIDE_CDN_BASE,
  PYODIDE_VERSION,
  PYTHON_INCOMPATIBLE_NATIVE_PACKAGES,
  classifyPythonDependency,
  parsePytestSummary,
  parsePythonDependencies,
} from '../pythonEcosystem';
import {
  buildWorkerSecurityPreamble,
  clampNativeOutput,
  DEFAULT_NATIVE_EXECUTION_MS,
  MAX_NATIVE_OUTPUT_BYTES,
  sanitizeNativeEntryPath,
  sanitizeWorkspaceFiles,
} from '../security';
import type {
  NativeArtifact,
  NativeDataFrameSummary,
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativePlotImage,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
} from '../types';
import { IsolatedWorkerClient } from '../workerClient';

const PYODIDE_BASE_URL = PYODIDE_CDN_BASE;
const MAX_PLOT_IMAGES = 4;
const MAX_ARTIFACT_BYTES = 512 * 1024;
const SENSITIVE_ENV_KEY_RE = /(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|auth|cookie|credential|service[_-]?role|supabase|github[_-]?pat|aws_)/i;

function sanitizePythonEnv(env?: Record<string, string>): Record<string, string> {
  if (!env || typeof env !== 'object') return {};
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (!k || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    if (SENSITIVE_ENV_KEY_RE.test(k)) continue;
    clean[k] = String(v ?? '');
  }
  return clean;
}

function sanitizeRelativeDir(raw?: string): string {
  if (!raw || !raw.trim() || raw.trim() === '.' || raw.trim() === './') return '';
  return sanitizeNativeEntryPath(raw, '');
}

export interface PythonPackageOperationResult {
  installed: string[];
  alreadyLoaded: string[];
  rejected: Array<{ name: string; status: 'incompatible-native' | 'pypi-blocked'; reason: string }>;
  errors: Array<{ name: string; message: string }>;
}

export const PYTHON_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'python',
  label: `Python 3.12 (Pyodide ${PYODIDE_VERSION})`,
  runtimeName: `Pyodide v${PYODIDE_VERSION} (CPython 3.12.7 WebAssembly)`,
  license: 'MPL-2.0 / PSF',
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: false,
  supportsPackages: true,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: false,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    `Runs CPython 3.12.7 in an opaque-origin sandboxed Web Worker via Pyodide v${PYODIDE_VERSION}.`,
    'Supports multi-file imports, script args/stdin/cwd, persistent REPL/cell namespaces, pytest, Matplotlib PNG figure capture, CSV/JSON DataFrame inspection, and local in-process WSGI/ASGI handler preview.',
    'Prebuilt Pyodide 0.27.8 packages (numpy, pandas, scipy, matplotlib, scikit-learn, sympy, networkx, pytest, micropip, pydantic, Jinja2, Pillow, statsmodels) load from the pinned CDN lockfile.',
    'Unsupported: native C/CUDA wheels not compiled for Pyodide (torch, tensorflow, psycopg2, mysqlclient, opencv-python, playwright, grpcio, uvloop), external PyPI downloads (blocked by sandbox CSP), raw TCP/UDP sockets (uvicorn, gunicorn, app.run, runserver), subprocesses, and multiprocessing.',
  ],
};

function buildPyodideWorkerScript(): string {
  const security = buildWorkerSecurityPreamble([PYODIDE_BASE_URL]);
  const lockedNamesJson = JSON.stringify(Object.keys(PYODIDE_0278_PACKAGES));
  const nativeMapJson = JSON.stringify(PYTHON_INCOMPATIBLE_NATIVE_PACKAGES);

  return `
${security}
const LOCKED_PACKAGES = new Set(${lockedNamesJson});
const INCOMPATIBLE_NATIVE = ${nativeMapJson};
const MAX_OUTPUT = ${MAX_NATIVE_OUTPUT_BYTES};
const MAX_PLOTS = ${MAX_PLOT_IMAGES};
const MAX_ARTIFACT = ${MAX_ARTIFACT_BYTES};

let loadPyodideFn = null;
let pyodide = null;
let loadedPackages = new Set();
let knownWorkspacePaths = new Set();
let stdoutChunks = [];
let stderrChunks = [];
let outputBytes = 0;
let outputTruncated = false;

function normalizePkg(raw) {
  const norm = String(raw || '').trim().toLowerCase().replace(/[_.-]+/g, '-');
  if (norm === 'sklearn') return 'scikit-learn';
  if (norm === 'bs4') return 'beautifulsoup4';
  if (norm === 'pil') return 'pillow';
  return norm;
}

function resetBuffers() {
  stdoutChunks = [];
  stderrChunks = [];
  outputBytes = 0;
  outputTruncated = false;
}

function pushChunk(target, line) {
  if (outputTruncated) return;
  const text = String(line ?? '');
  if (outputBytes + text.length > MAX_OUTPUT) {
    outputTruncated = true;
    target.push(text.slice(0, Math.max(0, MAX_OUTPUT - outputBytes)));
    return;
  }
  outputBytes += text.length + 1;
  target.push(text);
}

function writeWorkspace(files, pruneRemoved) {
  if (!pyodide) return;
  pyodide.FS.mkdirTree('/workspace');
  const nextPaths = new Set();
  for (const file of files || []) {
    const clean = String(file.path || '').replace(/^\\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\\0')) continue;
    nextPaths.add(clean);
    const fullPath = '/workspace/' + clean;
    const slash = fullPath.lastIndexOf('/');
    if (slash > 0) {
      pyodide.FS.mkdirTree(fullPath.slice(0, slash));
    }
    pyodide.FS.writeFile(fullPath, String(file.content ?? ''));
  }
  if (pruneRemoved) {
    for (const prev of knownWorkspacePaths) {
      if (!nextPaths.has(prev)) {
        try { pyodide.FS.unlink('/workspace/' + prev); } catch {}
      }
    }
  }
  knownWorkspacePaths = nextPaths;
}

function parseManifestDepsFromFiles(files) {
  const names = [];
  const seen = new Set();
  const add = (raw) => {
    const norm = normalizePkg(raw);
    if (!norm || !/^[a-z0-9-]+$/.test(norm) || seen.has(norm)) return;
    seen.add(norm);
    names.push(norm);
  };
  for (const file of files || []) {
    const base = String(file.path || '').split('/').pop().toLowerCase();
    const content = String(file.content || '');
    if (/^requirements(?:[-_.a-z0-9]+)?\\.txt$/i.test(base)) {
      for (const rawLine of content.split(/\\r?\\n/)) {
        const line = rawLine.split('#')[0].trim();
        if (!line || line.startsWith('-')) continue;
        const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
        if (m) add(m[1]);
      }
    } else if (base === 'pyproject.toml') {
      let section = '';
      let inArray = false;
      for (const rawLine of content.split(/\\r?\\n/)) {
        const line = rawLine.split('#')[0].trim();
        if (!line) continue;
        const sec = /^\\[([^\\]]+)\\]$/.exec(line);
        if (sec) { section = sec[1].toLowerCase(); inArray = false; continue; }
        if (section === 'project' && /^dependencies\\s*=\\s*\\[/i.test(line)) {
          const inner = /\\[([^\\]]*)\\]/.exec(line);
          if (inner) {
            for (const tok of inner[1].split(',')) {
              const m = /^['"]?([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(tok.trim());
              if (m) add(m[1]);
            }
          } else { inArray = true; }
          continue;
        }
        if (inArray) {
          if (line.includes(']')) inArray = false;
          for (const m of line.matchAll(/['"]([A-Za-z0-9][A-Za-z0-9._-]*)/g)) add(m[1]);
          continue;
        }
        if (section === 'tool.poetry.dependencies' || section === 'project.optional-dependencies') {
          const kv = /^([A-Za-z0-9][A-Za-z0-9._-]*)\\s*=/.exec(line);
          if (kv && kv[1].toLowerCase() !== 'python') add(kv[1]);
        }
      }
    }
  }
  return names;
}

async function installPackageList(rawNames, emitWarnings) {
  const result = { installed: [], alreadyLoaded: [], rejected: [], errors: [] };
  for (const raw of rawNames || []) {
    const pkg = normalizePkg(raw);
    if (!pkg || !/^[a-z0-9-]+$/.test(pkg)) continue;
    if (loadedPackages.has(pkg)) {
      result.alreadyLoaded.push(pkg);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(INCOMPATIBLE_NATIVE, pkg)) {
      const reason = INCOMPATIBLE_NATIVE[pkg];
      result.rejected.push({ name: pkg, status: 'incompatible-native', reason });
      if (emitWarnings) {
        const msg = '[package rejected] ' + pkg + ': ' + reason;
        pushChunk(stderrChunks, msg);
        self.postMessage({ kind: 'log', level: 'warn', message: msg });
      }
      continue;
    }
    if (!LOCKED_PACKAGES.has(pkg)) {
      const reason = 'Not in Pyodide ${PYODIDE_VERSION} prebuilt lockfile; external PyPI downloads are disabled by sandbox CSP.';
      result.rejected.push({ name: pkg, status: 'pypi-blocked', reason });
      if (emitWarnings) {
        const msg = '[package skipped] ' + pkg + ': ' + reason;
        pushChunk(stderrChunks, msg);
        self.postMessage({ kind: 'log', level: 'warn', message: msg });
      }
      continue;
    }
    self.postMessage({ kind: 'progress', label: 'Loading Pyodide package: ' + pkg });
    try {
      await pyodide.loadPackage([pkg]);
      loadedPackages.add(pkg);
      result.installed.push(pkg);
      self.postMessage({ kind: 'log', level: 'success', message: 'Loaded Pyodide package: ' + pkg });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      result.errors.push({ name: pkg, message: msg });
      if (emitWarnings) {
        pushChunk(stderrChunks, '[package error] ' + pkg + ': ' + msg);
        self.postMessage({ kind: 'log', level: 'warn', message: 'Failed to load ' + pkg + ': ' + msg });
      }
    }
  }
  return result;
}

async function ensureRequirements(files) {
  const specs = parseManifestDepsFromFiles(files);
  if (specs.length === 0) return;
  await installPackageList(specs, true);
}

function capturePlotsAndArtifactsPy(exportPathsJson) {
  return \`
_gb_plots = []
try:
    if 'matplotlib.pyplot' in sys.modules:
        import base64 as _b64, io as _io
        _plt = sys.modules['matplotlib.pyplot']
        for _idx, _fnum in enumerate(_plt.get_fignums()[:${MAX_PLOT_IMAGES}]):
            _fig = _plt.figure(_fnum)
            _buf = _io.BytesIO()
            _fig.savefig(_buf, format='png', bbox_inches='tight', dpi=100)
            _raw = _buf.getvalue()
            if len(_raw) <= ${MAX_ARTIFACT_BYTES}:
                _gb_plots.append({'mimeType': 'image/png', 'dataBase64': _b64.b64encode(_raw).decode('ascii'), 'label': 'Figure ' + str(_fnum)})
        _plt.close('all')
except Exception as _pe:
    print('[plot capture warning]', _pe, file=sys.stderr)

_gb_artifacts = []
try:
    import base64 as _b64a, mimetypes as _mt, os as _osa
    for _rel in \${exportPathsJson}:
        _clean = str(_rel).lstrip('/').replace(chr(92), '/')
        if not _clean or '..' in _clean.split('/'):
            continue
        _full = '/workspace/' + _clean
        if _osa.path.isfile(_full) and _osa.path.getsize(_full) <= ${MAX_ARTIFACT_BYTES}:
            _mime = _mt.guess_type(_clean)[0] or 'application/octet-stream'
            with open(_full, 'rb') as _fh:
                _data = _fh.read()
            if _mime.startswith('text/') or _mime in ('application/json', 'image/svg+xml'):
                _gb_artifacts.append({'path': _clean, 'mimeType': _mime, 'text': _data.decode('utf-8', errors='replace'), 'sizeBytes': len(_data)})
            else:
                _gb_artifacts.append({'path': _clean, 'mimeType': _mime, 'contentBase64': _b64a.b64encode(_data).decode('ascii'), 'sizeBytes': len(_data)})
except Exception as _ae:
    print('[artifact warning]', _ae, file=sys.stderr)
\`;
}

function validateSafeRel(raw) {
  const clean = String(raw || '').trim().replace(/^\\/+/, '').replace(/^(?:\\.\\/)+/, '');
  if (/^[a-zA-Z]:/.test(clean) || clean.includes('..') || clean.includes('\\0')) {
    throw new Error('Unsafe path rejected: ' + raw);
  }
  return clean;
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading Pyodide v${PYODIDE_VERSION} WASM runtime...' });
      if (!loadPyodideFn) {
        const mod = await import('${PYODIDE_BASE_URL}pyodide.mjs');
        loadPyodideFn = mod.loadPyodide;
      }
      pyodide = await loadPyodideFn({
        indexURL: '${PYODIDE_BASE_URL}',
        stdout: (line) => pushChunk(stdoutChunks, line),
        stderr: (line) => pushChunk(stderrChunks, line),
      });
      await pyodide.runPythonAsync("import os; os.environ['MPLBACKEND'] = 'Agg'; globals().setdefault('__gb_cell_ns__', {'__name__': '__main__'}); globals().setdefault('__gb_repl_namespaces__', {})");
      writeWorkspace(payload && payload.files, false);
      await ensureRequirements(payload && payload.files);
      self.postMessage({ kind: 'response', id, ok: true, result: { ready: true, packagesLoaded: Array.from(loadedPackages).sort() } });
      return;
    }

    if (method === 'syncFiles') {
      if (pyodide) {
        writeWorkspace(payload && payload.files, Boolean(payload && payload.pruneRemoved));
      }
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true } });
      return;
    }

    if (method === 'listPackages') {
      self.postMessage({ kind: 'response', id, ok: true, result: { packages: Array.from(loadedPackages).sort() } });
      return;
    }

    if (method === 'installPackages') {
      if (!pyodide) throw new Error('Pyodide runtime not initialized.');
      resetBuffers();
      const res = await installPackageList((payload && payload.packages) || [], true);
      self.postMessage({ kind: 'response', id, ok: true, result: { ...res, packagesLoaded: Array.from(loadedPackages).sort() } });
      return;
    }

    if (method === 'removePackage') {
      if (!pyodide) throw new Error('Pyodide runtime not initialized.');
      const pkg = normalizePkg(payload && payload.name);
      loadedPackages.delete(pkg);
      await pyodide.runPythonAsync(\`
import sys
_p = \${JSON.stringify(pkg.replace(/-/g, '_'))}
for _k in list(sys.modules.keys()):
    if _k == _p or _k.startswith(_p + '.'):
        del sys.modules[_k]
\`);
      self.postMessage({ kind: 'response', id, ok: true, result: { removed: pkg, packagesLoaded: Array.from(loadedPackages).sort(), note: 'Unloaded from session module cache; reset worker to reclaim WASM heap pages.' } });
      return;
    }

    if (method === 'inspectDataset') {
      if (!pyodide) throw new Error('Pyodide runtime not initialized.');
      const relPath = validateSafeRel(payload && payload.path);
      if (!relPath) throw new Error('Dataset path is required.');
      const fullPath = '/workspace/' + relPath;
      const summaryJson = await pyodide.runPythonAsync(\`
import csv, json, os
_path = \${JSON.stringify(fullPath)}
if not os.path.isfile(_path):
    raise FileNotFoundError('Dataset not found: ' + \${JSON.stringify(relPath)})
_lower = _path.lower()
if 'pandas' in __import__('sys').modules and (_lower.endswith('.csv') or _lower.endswith('.json')):
    _pd = __import__('pandas')
    _df = _pd.read_csv(_path) if _lower.endswith('.csv') else _pd.read_json(_path)
    _res = {
        'name': os.path.basename(_path),
        'columns': [str(c) for c in _df.columns.tolist()],
        'rowCount': int(len(_df)),
        'dtypes': {str(k): str(v) for k, v in _df.dtypes.to_dict().items()},
        'sampleRows': json.loads(_df.head(10).to_json(orient='records')),
    }
elif _lower.endswith('.csv'):
    with open(_path, 'r', encoding='utf-8', newline='') as _f:
        _rows = list(csv.DictReader(_f))
    _cols = list(_rows[0].keys()) if _rows else []
    _res = {'name': os.path.basename(_path), 'columns': _cols, 'rowCount': len(_rows), 'dtypes': {c: 'str' for c in _cols}, 'sampleRows': _rows[:10]}
elif _lower.endswith('.json'):
    with open(_path, 'r', encoding='utf-8') as _f:
        _obj = json.load(_f)
    _rows = _obj if isinstance(_obj, list) else [_obj]
    _cols = sorted({str(k) for r in _rows if isinstance(r, dict) for k in r.keys()})
    _res = {'name': os.path.basename(_path), 'columns': _cols, 'rowCount': len(_rows), 'dtypes': {c: 'json' for c in _cols}, 'sampleRows': [r for r in _rows[:10] if isinstance(r, dict)]}
else:
    raise ValueError('Unsupported dataset extension (use .csv or .json).')
json.dumps(_res)
\`);
      self.postMessage({ kind: 'response', id, ok: true, result: JSON.parse(summaryJson) });
      return;
    }

    if (method === 'resetNamespace') {
      if (!pyodide) throw new Error('Pyodide runtime not initialized.');
      const nsId = String((payload && payload.namespaceId) || '').trim();
      await pyodide.runPythonAsync(\`
_ns_map = globals().setdefault('__gb_repl_namespaces__', {})
_ns_id = \${JSON.stringify(nsId)}
if _ns_id:
    _ns_map[_ns_id] = {'__name__': '__main__'}
else:
    globals()['__gb_cell_ns__'] = {'__name__': '__main__'}
\`);
      self.postMessage({ kind: 'response', id, ok: true, result: { reset: true, namespaceId: nsId || '__default__' } });
      return;
    }

    if (method === 'execute') {
      if (!pyodide) throw new Error('Pyodide runtime not initialized.');
      const t0 = performance.now();
      resetBuffers();
      const files = (payload && payload.files) || [];
      if (files.length > 0) {
        writeWorkspace(files, Boolean(payload && payload.pruneRemoved));
        await ensureRequirements(files);
      }

      const mode = String((payload && payload.mode) || 'script');
      const relCwd = validateSafeRel((payload && payload.cwd) || '');
      const fullCwd = relCwd ? '/workspace/' + relCwd : '/workspace';
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];
      const stdinText = String((payload && payload.stdin) || '');
      const envObj = (payload && payload.env && typeof payload.env === 'object') ? payload.env : {};
      const exportPaths = Array.isArray(payload && payload.exportPaths) ? payload.exportPaths.map(String) : [];
      const exportPathsJson = JSON.stringify(exportPaths);

      if (mode === 'repl' || mode === 'cell') {
        const code = String((payload && payload.code) || '');
        const namespaceId = String((payload && payload.namespaceId) || '').trim();
        const rawJson = await pyodide.runPythonAsync(\`
import ast, io, json, os, sys, traceback
os.makedirs(\${JSON.stringify(fullCwd)}, exist_ok=True)
os.chdir(\${JSON.stringify(fullCwd)})
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
_ns_id = \${JSON.stringify(namespaceId)}
if _ns_id:
    _ns_map = globals().setdefault('__gb_repl_namespaces__', {})
    _ns = _ns_map.setdefault(_ns_id, {'__name__': '__main__'})
else:
    _ns = globals().setdefault('__gb_cell_ns__', {'__name__': '__main__'})
_orig_stdin = sys.stdin
sys.stdin = io.StringIO(\${JSON.stringify(stdinText)})
_expr_repr = None
_exit_code = 0
try:
    _tree = ast.parse(\${JSON.stringify(code)}, filename='<console>', mode='exec')
    if _tree.body and isinstance(_tree.body[-1], ast.Expr):
        _last = _tree.body.pop()
        if _tree.body:
            exec(compile(_tree, '<console>', 'exec'), _ns)
        _val = eval(compile(ast.Expression(_last.value), '<console>', 'eval'), _ns)
        if _val is not None:
            _expr_repr = repr(_val)
    else:
        exec(compile(_tree, '<console>', 'exec'), _ns)
except SystemExit as _exc:
    _c = _exc.code
    _exit_code = int(_c) if isinstance(_c, int) else (0 if _c is None else 1)
except SyntaxError:
    traceback.print_exc()
    _exit_code = 1
except Exception:
    traceback.print_exc()
    _exit_code = 1
finally:
    sys.stdin = _orig_stdin
\${capturePlotsAndArtifactsPy(exportPathsJson)}
json.dumps({'exitCode': _exit_code, 'cellExpressionResult': _expr_repr, 'plotImages': _gb_plots, 'artifacts': _gb_artifacts})
\`);
        const parsed = JSON.parse(rawJson);
        const durationMs = Math.round(performance.now() - t0);
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            stdout: stdoutChunks.join('\\n'),
            stderr: stderrChunks.join('\\n'),
            exitCode: Number(parsed.exitCode) || 0,
            durationMs,
            truncated: outputTruncated,
            cellExpressionResult: parsed.cellExpressionResult ?? undefined,
            plotImages: parsed.plotImages || [],
            artifacts: parsed.artifacts || [],
            packagesLoaded: Array.from(loadedPackages).sort(),
          },
        });
        return;
      }

      if (mode === 'pytest') {
        if (!loadedPackages.has('pytest')) {
          await installPackageList(['pytest'], true);
        }
        const pytestArgs = Array.isArray(payload && payload.pytestArgs) && payload.pytestArgs.length > 0
          ? payload.pytestArgs.map(String)
          : ['-q', '--tb=short'];
        const rawJson = await pyodide.runPythonAsync(\`
import importlib, json, os, sys
import pytest
os.chdir(\${JSON.stringify(fullCwd)})
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
importlib.invalidate_caches()
for _m in list(sys.modules.keys()):
    _mod = sys.modules.get(_m)
    _file = getattr(_mod, '__file__', None)
    if isinstance(_file, str) and _file.startswith('/workspace') and _m != '__main__':
        del sys.modules[_m]
_code = int(pytest.main(\${JSON.stringify(pytestArgs)}))
json.dumps({'exitCode': _code})
\`);
        const parsed = JSON.parse(rawJson);
        const durationMs = Math.round(performance.now() - t0);
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            stdout: stdoutChunks.join('\\n'),
            stderr: stderrChunks.join('\\n'),
            exitCode: Number(parsed.exitCode) || 0,
            durationMs,
            truncated: outputTruncated,
            packagesLoaded: Array.from(loadedPackages).sort(),
          },
        });
        return;
      }

      const rawEntry = String((payload && payload.entryFile) || 'main.py').trim();
      const entryFile = validateSafeRel(rawEntry);
      if (!entryFile) throw new Error('Unsafe entry path rejected: ' + rawEntry);
      const fullEntry = '/workspace/' + entryFile;
      try {
        pyodide.FS.stat(fullEntry);
      } catch {
        throw new Error('Python entrypoint not found: ' + entryFile);
      }

      if (mode === 'wsgi' || mode === 'asgi') {
        const reqPath = String((payload && payload.requestPath) || '/');
        const reqMethod = String((payload && payload.method) || 'GET').toUpperCase();
        const reqBody = String((payload && payload.body) || '');
        const reqContentType = String((payload && payload.contentType) || '');
        const runnerWebPy = mode === 'wsgi' ? \`
import importlib.util, io, json, os, sys, traceback
from urllib.parse import urlsplit
os.chdir(\${JSON.stringify(fullCwd)})
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
_spec = importlib.util.spec_from_file_location('__gb_web_app__', \${JSON.stringify(fullEntry)})
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
_app = getattr(_mod, 'application', None) or getattr(_mod, 'app', None)
if not callable(_app):
    raise RuntimeError('WSGI entrypoint must expose callable "application" or "app".')
_u = urlsplit(\${JSON.stringify(reqPath)})
_body_bytes = \${JSON.stringify(reqBody)}.encode('utf-8')
_environ = {
    'REQUEST_METHOD': \${JSON.stringify(reqMethod)},
    'PATH_INFO': _u.path or '/',
    'QUERY_STRING': _u.query or '',
    'SERVER_NAME': 'pyodide.local',
    'SERVER_PORT': '80',
    'SERVER_PROTOCOL': 'HTTP/1.1',
    'CONTENT_TYPE': \${JSON.stringify(reqContentType)},
    'CONTENT_LENGTH': str(len(_body_bytes)),
    'wsgi.version': (1, 0),
    'wsgi.url_scheme': 'http',
    'wsgi.input': io.BytesIO(_body_bytes),
    'wsgi.errors': sys.stderr,
    'wsgi.multithread': False,
    'wsgi.multiprocess': False,
    'wsgi.run_once': True,
}
_meta = {'status': '200 OK', 'headers': []}
def _start_response(status, headers, exc_info=None):
    _meta['status'] = status
    _meta['headers'] = headers
_chunks = list(_app(_environ, _start_response))
_resp_bytes = b''.join(_chunks)
_status_code = int(str(_meta['status']).split(' ')[0])
_mime = 'text/plain; charset=utf-8'
for _hk, _hv in _meta['headers']:
    if _hk.lower() == 'content-type':
        _mime = _hv
        break
json.dumps({'statusCode': _status_code, 'mimeType': _mime, 'body': _resp_bytes.decode('utf-8', errors='replace'), 'currentPath': _u.path or '/'})
\` : \`
import asyncio, importlib.util, json, os, sys
from urllib.parse import urlsplit
os.chdir(\${JSON.stringify(fullCwd)})
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
_spec = importlib.util.spec_from_file_location('__gb_asgi_app__', \${JSON.stringify(fullEntry)})
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
_app = getattr(_mod, 'app', None) or getattr(_mod, 'application', None)
if not callable(_app):
    raise RuntimeError('ASGI entrypoint must expose async callable "app" or "application".')
_u = urlsplit(\${JSON.stringify(reqPath)})
_req_bytes = \${JSON.stringify(reqBody)}.encode('utf-8')
_headers = []
if \${JSON.stringify(reqContentType)}:
    _headers.append((b'content-type', \${JSON.stringify(reqContentType)}.encode('latin-1')))
_scope = {
    'type': 'http',
    'asgi': {'version': '3.0'},
    'http_version': '1.1',
    'method': \${JSON.stringify(reqMethod)},
    'scheme': 'http',
    'path': _u.path or '/',
    'raw_path': (_u.path or '/').encode('utf-8'),
    'query_string': (_u.query or '').encode('utf-8'),
    'headers': _headers,
    'server': ('pyodide.local', 80),
}
_sent = {'status': 200, 'headers': [], 'chunks': []}
_recv_state = {'done': False}
async def _receive():
    if not _recv_state['done']:
        _recv_state['done'] = True
        return {'type': 'http.request', 'body': _req_bytes, 'more_body': False}
    return {'type': 'http.disconnect'}
async def _send(message):
    if message.get('type') == 'http.response.start':
        _sent['status'] = int(message.get('status', 200))
        _sent['headers'] = [(k.decode('latin-1'), v.decode('latin-1')) for k, v in message.get('headers', [])]
    elif message.get('type') == 'http.response.body':
        _sent['chunks'].append(message.get('body', b''))
await _app(_scope, _receive, _send)
_mime = 'text/plain; charset=utf-8'
for _hk, _hv in _sent['headers']:
    if _hk.lower() == 'content-type':
        _mime = _hv
        break
json.dumps({'statusCode': _sent['status'], 'mimeType': _mime, 'body': b''.join(_sent['chunks']).decode('utf-8', errors='replace'), 'currentPath': _u.path or '/'})
\`;
        const rawWeb = await pyodide.runPythonAsync(runnerWebPy);
        const parsedWeb = JSON.parse(rawWeb);
        const durationMs = Math.round(performance.now() - t0);
        const isHtml = String(parsedWeb.mimeType || '').toLowerCase().includes('html');
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            stdout: isHtml ? stdoutChunks.join('\\n') : parsedWeb.body,
            stderr: stderrChunks.join('\\n'),
            html: isHtml ? parsedWeb.body : undefined,
            statusCode: parsedWeb.statusCode,
            mimeType: parsedWeb.mimeType,
            currentPath: parsedWeb.currentPath,
            exitCode: parsedWeb.statusCode >= 500 ? 1 : 0,
            durationMs,
            truncated: outputTruncated,
            packagesLoaded: Array.from(loadedPackages).sort(),
          },
        });
        return;
      }

      // Standard multi-file script execution with argv, stdin, cwd, env, plots & artifacts
      const runnerPy = \`
import importlib, io, json, os, runpy, sys, traceback
os.makedirs(\${JSON.stringify(fullCwd)}, exist_ok=True)
os.chdir(\${JSON.stringify(fullCwd)})
if '/workspace' not in sys.path:
    sys.path.insert(0, '/workspace')
importlib.invalidate_caches()
for _m in list(sys.modules.keys()):
    _mod = sys.modules.get(_m)
    _file = getattr(_mod, '__file__', None)
    if isinstance(_file, str) and _file.startswith('/workspace') and _m != '__main__':
        del sys.modules[_m]
for _ek, _ev in \${JSON.stringify(envObj)}.items():
    os.environ[_ek] = str(_ev)
_orig_argv = list(sys.argv)
_orig_stdin = sys.stdin
sys.argv = [\${JSON.stringify(entryFile)}] + \${JSON.stringify(args)}
sys.stdin = io.StringIO(\${JSON.stringify(stdinText)})
_exit_code = 0
try:
    runpy.run_path(\${JSON.stringify(fullEntry)}, run_name='__main__')
except SystemExit as _exc:
    _code = _exc.code
    _exit_code = int(_code) if isinstance(_code, int) else (0 if _code is None else 1)
except Exception:
    traceback.print_exc()
    _exit_code = 1
finally:
    sys.argv = _orig_argv
    sys.stdin = _orig_stdin
\${capturePlotsAndArtifactsPy(exportPathsJson)}
json.dumps({'exitCode': _exit_code, 'plotImages': _gb_plots, 'artifacts': _gb_artifacts})
\`;
      const rawRes = await pyodide.runPythonAsync(runnerPy);
      const parsedRes = JSON.parse(rawRes);
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          stdout: stdoutChunks.join('\\n'),
          stderr: stderrChunks.join('\\n'),
          exitCode: Number(parsedRes.exitCode) || 0,
          durationMs,
          truncated: outputTruncated,
          plotImages: parsedRes.plotImages || [],
          artifacts: parsedRes.artifacts || [],
          packagesLoaded: Array.from(loadedPackages).sort(),
        },
      });
      return;
    }

    throw new Error('Unknown Python worker method: ' + method);
  } catch (err) {
    self.postMessage({
      kind: 'response',
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
`;
}

export class PyodideWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'python' as const;
  public readonly capabilities = PYTHON_CAPABILITIES;
  private client = new IsolatedWorkerClient(buildPyodideWorkerScript, false, [PYODIDE_BASE_URL]);

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    const safeFiles = sanitizeWorkspaceFiles(files);
    const deps = parsePythonDependencies(files);
    for (const d of deps) {
      if (d.status === 'incompatible-native') {
        onLog({ level: 'warn', message: `Skipping incompatible native dependency "${d.name}": ${d.reason}` });
      }
    }
    onLog({ level: 'info', message: `Initializing Pyodide ${PYODIDE_VERSION} WebAssembly runtime...` });
    await this.client.call('init', { files: safeFiles }, 150_000, onLog, onProgress);
    onLog({ level: 'success', message: `Python 3.12 (Pyodide ${PYODIDE_VERSION}) runtime ready.` });
  }

  public async syncFiles(files: ProjectFile[], pruneRemoved = true): Promise<void> {
    if (!this.client.isAlive()) return;
    await this.client.call('syncFiles', { files: sanitizeWorkspaceFiles(files), pruneRemoved }, 10_000);
  }

  public async listPackages(): Promise<string[]> {
    const res = await this.client.call<{ packages: string[] }>('listPackages', {}, 10_000);
    return res.packages || [];
  }

  public async installPackages(
    names: string[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<PythonPackageOperationResult> {
    const preRejected: PythonPackageOperationResult['rejected'] = [];
    const allowedToSend: string[] = [];
    for (const raw of names || []) {
      const classified = classifyPythonDependency(raw, '', 'manual');
      if (classified.status === 'incompatible-native') {
        preRejected.push({ name: classified.normalizedName, status: 'incompatible-native', reason: classified.reason });
        onLog({ level: 'warn', message: `Rejected native wheel "${raw}": ${classified.reason}` });
      } else if (classified.status === 'pypi-blocked') {
        preRejected.push({ name: classified.normalizedName, status: 'pypi-blocked', reason: classified.reason });
        onLog({ level: 'warn', message: `Blocked "${raw}": ${classified.reason}` });
      } else {
        allowedToSend.push(classified.normalizedName);
      }
    }
    if (allowedToSend.length === 0) {
      return { installed: [], alreadyLoaded: [], rejected: preRejected, errors: [] };
    }
    const res = await this.client.call<PythonPackageOperationResult>(
      'installPackages',
      { packages: allowedToSend },
      180_000,
      onLog,
      onProgress,
    );
    return {
      installed: res.installed || [],
      alreadyLoaded: res.alreadyLoaded || [],
      rejected: [...preRejected, ...(res.rejected || [])],
      errors: res.errors || [],
    };
  }

  public async removePackage(name: string): Promise<{ removed: string; packagesLoaded: string[]; note: string }> {
    return this.client.call('removePackage', { name }, 10_000);
  }

  public async resetNamespace(namespaceId?: string): Promise<void> {
    if (!this.client.isAlive()) return;
    await this.client.call('resetNamespace', { namespaceId: namespaceId ?? '' }, 10_000);
  }

  public async inspectDataset(path: string): Promise<NativeDataFrameSummary> {
    const clean = sanitizeNativeEntryPath(path, '');
    return this.client.call<NativeDataFrameSummary>('inspectDataset', { path: clean }, 30_000);
  }

  public async execute(
    request: NativeExecutionRequest,
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const mode = request.mode ?? 'script';
    const safeFiles = sanitizeWorkspaceFiles(
      (request as NativeExecutionRequest & { _files?: ProjectFile[] })._files ?? [],
    );

    let entryFile = 'main.py';
    if (mode !== 'repl' && mode !== 'cell' && mode !== 'pytest') {
      try {
        entryFile = sanitizeNativeEntryPath(request.entryFile || 'main.py');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        onLog({ level: 'error', message: msg });
        return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: 0, error: msg };
      }
    }

    let safeCwd = '';
    try {
      safeCwd = sanitizeRelativeDir(request.cwd);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ level: 'error', message: msg });
      return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: 0, error: msg };
    }

    onLog({ level: 'info', message: mode === 'pytest' ? `pytest ${(request.pytestArgs || []).join(' ')}` : `python (${mode}) ${entryFile}` });

    try {
      const timeoutMs = mode === 'pytest' ? 60_000 : this.capabilities.maxExecutionMs;
      const res = await this.client.call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        durationMs: number;
        truncated?: boolean;
        html?: string;
        statusCode?: number;
        mimeType?: string;
        currentPath?: string;
        plotImages?: NativePlotImage[];
        artifacts?: NativeArtifact[];
        cellExpressionResult?: string;
        packagesLoaded?: string[];
      }>(
        'execute',
        {
          mode,
          entryFile,
          files: safeFiles,
          cwd: safeCwd,
          args: request.args,
          stdin: request.stdin,
          code: request.code,
          namespaceId: request.namespaceId,
          pytestArgs: request.pytestArgs,
          env: sanitizePythonEnv(request.env),
          exportPaths: request.exportPaths,
          requestPath: request.requestPath,
          method: request.method,
          body: request.body,
          contentType: request.contentType,
        },
        timeoutMs,
        onLog,
      );

      const outClamped = clampNativeOutput(res.stdout || '');
      const errClamped = clampNativeOutput(res.stderr || '');
      const ok = res.exitCode === 0;
      if (outClamped.text) onLog({ level: ok ? 'info' : 'warn', message: outClamped.text });
      if (errClamped.text) onLog({ level: 'error', message: errClamped.text });

      const pytestSummary = mode === 'pytest'
        ? (() => {
            const parsed = parsePytestSummary(`${outClamped.text}\n${errClamped.text}`);
            return parsed ? { ...parsed, exitCode: res.exitCode } : { passed: 0, failed: 0, errors: ok ? 0 : 1, skipped: 0, exitCode: res.exitCode };
          })()
        : undefined;

      return {
        ok,
        stdout: outClamped.text,
        stderr: errClamped.text,
        exitCode: res.exitCode,
        html: res.html,
        statusCode: res.statusCode,
        mimeType: res.mimeType,
        currentPath: res.currentPath,
        durationMs: res.durationMs,
        truncated: Boolean(res.truncated || outClamped.truncated || errClamped.truncated),
        plotImages: res.plotImages,
        artifacts: res.artifacts,
        cellExpressionResult: res.cellExpressionResult,
        pytestSummary,
        packagesLoaded: res.packagesLoaded,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ level: 'error', message: msg });
      return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: 0, error: msg };
    }
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.client.cancel('Python execution cancelled; worker terminated.', onLog);
  }

  public async reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.client.terminate();
    this.client = new IsolatedWorkerClient(buildPyodideWorkerScript, false, [PYODIDE_BASE_URL]);
    await this.init(files, onLog, onProgress);
  }

  public dispose(): void {
    this.client.terminate();
  }
}

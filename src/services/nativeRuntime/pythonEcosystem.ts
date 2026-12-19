import type { ProjectFile } from '../../types/files';

/**
 * Python & Scientific Ecosystem Compatibility, Package Resolver & Diagnostics (MR-08).
 *
 * Strictly pinned to official Pyodide 0.27.8 (CPython 3.12.7) lockfile metadata
 * fetched from https://cdn.jsdelivr.net/pyodide/v0.27.8/full/pyodide-lock.json.
 * Pure and passive: never boots Pyodide, downloads wheels, or falls back to cloud execution.
 */

export const PYODIDE_VERSION = '0.27.8' as const;
export const PYODIDE_PYTHON_VERSION = '3.12.7' as const;
export const PYODIDE_CDN_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

export interface PyodideLockPackage {
  name: string;
  version: string;
  fileName: string;
  sha256: string;
  license?: string;
}

/** Verified subset of Pyodide 0.27.8 official lockfile packages (exact versions + SHA-256). */
export const PYODIDE_0278_PACKAGES: Readonly<Record<string, PyodideLockPackage>> = {
  numpy: {
    name: 'numpy',
    version: '2.0.2',
    fileName: 'numpy-2.0.2-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: 'ebb61241d962b98b21597d7ce43b67668a6d5bab3acec4fbe958657320d7cd08',
    license: 'BSD-3-Clause',
  },
  pandas: {
    name: 'pandas',
    version: '2.2.3',
    fileName: 'pandas-2.2.3-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: '5502f0f94f93a482b851d0b8ca43be692c1b8d20215a168313656847ff74d63a',
    license: 'BSD-3-Clause',
  },
  scipy: {
    name: 'scipy',
    version: '1.14.1',
    fileName: 'scipy-1.14.1-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: '997c50a61564a8ce6a56ea98a42e7f4427e5eb98475a73233e83df6a184f415c',
    license: 'BSD-3-Clause',
  },
  matplotlib: {
    name: 'matplotlib',
    version: '3.8.4',
    fileName: 'matplotlib-3.8.4-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: '50d4641b32e84ecb0a2c271728d4be73b1e0a0f5f29aa7dd6ea280f888b91340',
    license: 'PSF-based',
  },
  'scikit-learn': {
    name: 'scikit-learn',
    version: '1.6.1',
    fileName: 'scikit_learn-1.6.1-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: '022fe0061765894279b4ae1035e40da2cb436efa51d408f8e6214aacad0c631b',
    license: 'BSD-3-Clause',
  },
  sympy: {
    name: 'sympy',
    version: '1.13.3',
    fileName: 'sympy-1.13.3-py3-none-any.whl',
    sha256: 'f36c07ec53e3992f8d02ea833e4e277c51138791f07b508677dd37ef5c2965dd',
    license: 'BSD-3-Clause',
  },
  networkx: {
    name: 'networkx',
    version: '3.4.2',
    fileName: 'networkx-3.4.2-py3-none-any.whl',
    sha256: 'fc86ae678fdbab25783d543290dfd2fea8f9cc5161cdb4e61ce2687de57665bb',
    license: 'BSD-3-Clause',
  },
  pytest: {
    name: 'pytest',
    version: '8.1.1',
    fileName: 'pytest-8.1.1-py3-none-any.whl',
    sha256: '6807d755d66c89ea85cbc415eec062f59dbea7ef0de2cc862fdf326042fa0a3f',
    license: 'MIT',
  },
  micropip: {
    name: 'micropip',
    version: '0.9.0',
    fileName: 'micropip-0.9.0-py3-none-any.whl',
    sha256: '034f22763607744f982d2911170c50b496a38b8ba0535e5a09618475b1d7b051',
    license: 'MPL-2.0',
  },
  pydantic: {
    name: 'pydantic',
    version: '2.10.5',
    fileName: 'pydantic-2.10.5-py3-none-any.whl',
    sha256: 'dd344e353e3c3a2d972c1198744a4f4ba1e2ce586e903187cca9fdaafb46c63d',
    license: 'MIT',
  },
  'pydantic-core': {
    name: 'pydantic_core',
    version: '2.27.2',
    fileName: 'pydantic_core-2.27.2-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: 'eefd735db79e36e3425e4a821fc9df6cb172d2845f0d4a2a1038eb5f4d5c1d0c',
    license: 'MIT',
  },
  jinja2: {
    name: 'Jinja2',
    version: '3.1.3',
    fileName: 'Jinja2-3.1.3-py3-none-any.whl',
    sha256: '2c74f33712082b6807f96c6ad4466fe57307d79659887078952f1fa6572580b7',
    license: 'BSD-3-Clause',
  },
  pillow: {
    name: 'Pillow',
    version: '10.2.0',
    fileName: 'pillow-10.2.0-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: '43eab147a9355385a99eeac18fb577d4af2fe4bd0bbd23d3ba3ddb92e72c2815',
    license: 'HPND',
  },
  statsmodels: {
    name: 'statsmodels',
    version: '0.14.4',
    fileName: 'statsmodels-0.14.4-cp312-cp312-pyodide_2024_0_wasm32.whl',
    sha256: '4c89f4c9146b142216126042af0eb3927d5912485a50bfd333def06c5ad5fd8d',
    license: 'BSD-3-Clause',
  },
  beautifulsoup4: {
    name: 'beautifulsoup4',
    version: '4.12.3',
    fileName: 'beautifulsoup4-4.12.3-py3-none-any.whl',
    sha256: 'dadfaf468a0acbd3068e5ad8cfce9f7c364a58161307ccc49ab2452b4956e13b',
    license: 'MIT',
  },
  packaging: {
    name: 'packaging',
    version: '24.2',
    fileName: 'packaging-24.2-py3-none-any.whl',
    sha256: 'fbf6a5ace596eb8e28fe0089ecfc0bca2eb3930563e9ca06acb98ea5302b99f7',
    license: 'Apache-2.0 OR BSD-2-Clause',
  },
};

export const PYTHON_INCOMPATIBLE_NATIVE_PACKAGES: Readonly<Record<string, string>> = {
  torch: 'Requires CUDA/native C++ libtorch binaries unavailable in Pyodide WASM.',
  pytorch: 'Requires CUDA/native C++ libtorch binaries unavailable in Pyodide WASM.',
  tensorflow: 'Requires native C++ runtime/GPU libraries unavailable in Pyodide WASM.',
  psycopg2: 'Requires native libpq and TCP sockets unavailable in browser WASM.',
  'psycopg2-binary': 'Requires native libpq and TCP sockets unavailable in browser WASM.',
  mysqlclient: 'Requires native MySQL C client and TCP sockets unavailable in browser WASM.',
  'opencv-python': 'Native OpenCV wheel is not built for Pyodide 0.27.8; use Pillow or numpy/scipy.',
  'opencv-python-headless': 'Native OpenCV wheel is not built for Pyodide 0.27.8; use Pillow or numpy/scipy.',
  playwright: 'Requires native browser binaries and OS subprocesses.',
  selenium: 'Requires native WebDriver binaries and OS subprocesses.',
  grpcio: 'Requires native C++ gRPC core and raw TCP/HTTP2 sockets.',
  uvloop: 'Requires libuv POSIX event loop unavailable in WebAssembly.',
  greenlet: 'Requires native stack-switching C extension.',
  pycuda: 'Requires NVIDIA CUDA GPU driver.',
  uvicorn: 'Requires raw TCP server sockets (use in-process ASGI handler preview instead).',
  gunicorn: 'Requires POSIX fork/prefork processes and raw TCP sockets.',
};

export interface PythonWebFrameworkCompatibility {
  framework: 'flask' | 'django' | 'fastapi' | 'wsgi-stdlib' | 'asgi-stdlib';
  displayName: string;
  inPyodide0278Lockfile: boolean;
  prebuiltDependencies: string[];
  missingDependencies: string[];
  socketServerSupported: false | true;
  inProcessHandlerMode: 'wsgi' | 'asgi';
  status: 'supported' | 'experimental' | 'limited' | 'unsupported';
  notes: string;
}

export const PYTHON_WEB_FRAMEWORK_MATRIX: readonly PythonWebFrameworkCompatibility[] = [
  {
    framework: 'wsgi-stdlib',
    displayName: 'Pure-Python WSGI Handler (PEP 3333)',
    inPyodide0278Lockfile: true,
    prebuiltDependencies: [],
    missingDependencies: [],
    socketServerSupported: false,
    inProcessHandlerMode: 'wsgi',
    status: 'supported',
    notes: 'Zero external wheels required; local GET/POST request dispatch and HTML/JSON preview run natively inside the Pyodide worker.',
  },
  {
    framework: 'asgi-stdlib',
    displayName: 'Pure-Python ASGI Handler (ASGI 3.0)',
    inPyodide0278Lockfile: true,
    prebuiltDependencies: [],
    missingDependencies: [],
    socketServerSupported: false,
    inProcessHandlerMode: 'asgi',
    status: 'supported',
    notes: 'Zero external wheels required; async scope/receive/send request dispatch runs natively inside the Pyodide worker.',
  },
  {
    framework: 'flask',
    displayName: 'Flask',
    inPyodide0278Lockfile: false,
    prebuiltDependencies: ['jinja2'],
    missingDependencies: ['flask', 'werkzeug', 'itsdangerous', 'click', 'blinker'],
    socketServerSupported: false,
    inProcessHandlerMode: 'wsgi',
    status: 'limited',
    notes: 'Not in Pyodide 0.27.8 lockfile; requires PyPI network allowlist (currently blocked by sandbox CSP) or preloaded wheels. app.run() TCP server is unsupported; only in-process WSGI callable dispatch works when installed.',
  },
  {
    framework: 'fastapi',
    displayName: 'FastAPI',
    inPyodide0278Lockfile: false,
    prebuiltDependencies: ['pydantic', 'pydantic-core'],
    missingDependencies: ['fastapi', 'starlette', 'anyio', 'sniffio'],
    socketServerSupported: false,
    inProcessHandlerMode: 'asgi',
    status: 'limited',
    notes: 'pydantic 2.10.5 and pydantic_core 2.27.2 are prebuilt in Pyodide 0.27.8, but fastapi/starlette require PyPI access (currently blocked by sandbox CSP). uvicorn TCP server is unsupported; only in-process ASGI dispatch works when installed.',
  },
  {
    framework: 'django',
    displayName: 'Django',
    inPyodide0278Lockfile: false,
    prebuiltDependencies: [],
    missingDependencies: ['django', 'asgiref', 'sqlparse'],
    socketServerSupported: false,
    inProcessHandlerMode: 'wsgi',
    status: 'unsupported',
    notes: 'Not in Pyodide 0.27.8 lockfile; requires PyPI access (blocked by sandbox CSP). manage.py runserver, migrations on external DBs, and multiprocessing are unsupported in browser WASM.',
  },
];

export type PythonPackageStatus = 'prebuilt' | 'incompatible-native' | 'pypi-blocked';

export interface ParsedPythonDependency {
  name: string;
  normalizedName: string;
  specifier: string;
  sourcePath: string;
  status: PythonPackageStatus;
  lockVersion?: string;
  sha256?: string;
  reason: string;
}

export function normalizePythonPackageName(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[_.-]+/g, '-');
}

function resolveCanonicalKey(rawName: string): string {
  const norm = normalizePythonPackageName(rawName);
  if (norm in PYODIDE_0278_PACKAGES) return norm;
  if (norm in PYTHON_INCOMPATIBLE_NATIVE_PACKAGES) return norm;
  if (norm === 'sklearn') return 'scikit-learn';
  if (norm === 'bs4') return 'beautifulsoup4';
  if (norm === 'pil') return 'pillow';
  return norm;
}

export function classifyPythonDependency(
  rawName: string,
  specifier: string,
  sourcePath: string,
): ParsedPythonDependency {
  const cleanName = rawName.trim();
  const key = resolveCanonicalKey(cleanName);
  if (key in PYTHON_INCOMPATIBLE_NATIVE_PACKAGES) {
    return {
      name: cleanName,
      normalizedName: key,
      specifier,
      sourcePath,
      status: 'incompatible-native',
      reason: PYTHON_INCOMPATIBLE_NATIVE_PACKAGES[key],
    };
  }
  const locked = PYODIDE_0278_PACKAGES[key];
  if (locked) {
    return {
      name: locked.name,
      normalizedName: key,
      specifier,
      sourcePath,
      status: 'prebuilt',
      lockVersion: locked.version,
      sha256: locked.sha256,
      reason: `Prebuilt in Pyodide ${PYODIDE_VERSION} (${locked.fileName}).`,
    };
  }
  return {
    name: cleanName,
    normalizedName: key,
    specifier,
    sourcePath,
    status: 'pypi-blocked',
    reason: `Not in Pyodide ${PYODIDE_VERSION} prebuilt lockfile. External PyPI downloads are blocked by the isolated sandbox CSP (no hidden cloud fallback).`,
  };
}

/**
 * Passively parses requirements.txt and pyproject.toml without installing or
 * downloading packages. Rejects incompatible native wheels before fetch.
 */
export function parsePythonDependencies(files: ProjectFile[]): ParsedPythonDependency[] {
  const seen = new Map<string, ParsedPythonDependency>();

  const record = (rawName: string, specifier: string, sourcePath: string) => {
    const dep = classifyPythonDependency(rawName, specifier, sourcePath);
    if (!dep.normalizedName) return;
    if (!seen.has(dep.normalizedName)) {
      seen.set(dep.normalizedName, dep);
    }
  };

  for (const file of files || []) {
    const cleanPath = (file.path || '').replace(/^\/+/, '');
    const base = cleanPath.split('/').pop()?.toLowerCase() || '';
    const content = typeof file.content === 'string' ? file.content : '';
    if (!content.trim()) continue;

    if (/^requirements(?:[-_.a-z0-9]+)?\.txt$/i.test(base)) {
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.split('#')[0].trim();
        if (!line || line.startsWith('-')) continue;
        const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(line);
        if (match) {
          record(match[1], match[2].trim(), cleanPath);
        }
      }
    } else if (base === 'pyproject.toml') {
      const lines = content.split(/\r?\n/);
      let section = '';
      let inArray = false;
      for (const rawLine of lines) {
        const line = rawLine.split('#')[0].trim();
        if (!line) continue;
        const secMatch = /^\[([^\]]+)\]$/.exec(line);
        if (secMatch) {
          section = secMatch[1].toLowerCase();
          inArray = false;
          continue;
        }
        if (section === 'project' && /^dependencies\s*=\s*\[/i.test(line)) {
          const inner = /\[([^\]]*)\]/.exec(line);
          if (inner) {
            for (const tok of inner[1].split(',')) {
              const cleaned = tok.trim().replace(/^['"]|['"]$/g, '');
              const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(cleaned);
              if (m) record(m[1], m[2].trim(), cleanPath);
            }
          } else {
            inArray = true;
          }
          continue;
        }
        if (inArray) {
          if (line.includes(']')) {
            inArray = false;
          }
          for (const m of line.matchAll(/['"]([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([^'"]*)['"]/g)) {
            record(m[1], m[2].trim(), cleanPath);
          }
          continue;
        }
        if (section === 'tool.poetry.dependencies' || section === 'project.optional-dependencies') {
          const kv = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.+)$/.exec(line);
          if (kv && kv[1].toLowerCase() !== 'python') {
            record(kv[1], kv[2].trim().replace(/^['"]|['"]$/g, ''), cleanPath);
          }
        }
      }
    }
  }

  return Array.from(seen.values());
}

/** Discovers pytest-compatible test files passively without executing code. */
export function discoverPythonTestFiles(files: ProjectFile[]): string[] {
  return (files || [])
    .map((f) => (f.path || '').replace(/^\/+/, ''))
    .filter((p) => {
      if (!p.toLowerCase().endsWith('.py')) return false;
      const base = p.split('/').pop() || '';
      return /^test_.*\.py$/i.test(base) || /_test\.py$/i.test(base);
    })
    .sort();
}

export interface PythonDiagnosticResult {
  category:
    | 'module_not_found'
    | 'native_wheel_unsupported'
    | 'syntax_error'
    | 'socket_unsupported'
    | 'pytest_failure'
    | 'memory_error'
    | 'runtime_error';
  title: string;
  message: string;
  remediation: string;
}

/** Provides actionable diagnostics for Python/Pyodide stderr output. */
export function diagnosePythonOutput(stderr: string): PythonDiagnosticResult | null {
  if (!stderr || typeof stderr !== 'string') return null;

  const modMatch = /ModuleNotFoundError:\s*No module named ['"]([^'"]+)['"]/.exec(stderr);
  if (modMatch) {
    const modName = modMatch[1].split('.')[0];
    const classified = classifyPythonDependency(modName, '', 'runtime');
    if (classified.status === 'incompatible-native') {
      return {
        category: 'native_wheel_unsupported',
        title: `Native Python Package Unsupported: ${modName}`,
        message: classified.reason,
        remediation: 'Replace with a pure-Python/Pyodide-compatible package (e.g. numpy, scipy, Pillow, pandas) or run locally.',
      };
    }
    if (classified.status === 'prebuilt') {
      return {
        category: 'module_not_found',
        title: `Pyodide Package Not Loaded: ${modName}`,
        message: `${classified.name} (${classified.lockVersion}) is prebuilt in Pyodide ${PYODIDE_VERSION}.`,
        remediation: `Add "${classified.name}==${classified.lockVersion}" to requirements.txt or load it via installPackages(['${classified.normalizedName}']).`,
      };
    }
    return {
      category: 'module_not_found',
      title: `Module Not Found: ${modName}`,
      message: classified.reason,
      remediation: 'Verify local module import path or use a prebuilt Pyodide package.',
    };
  }

  if (/SyntaxError:|IndentationError:/.test(stderr)) {
    return {
      category: 'syntax_error',
      title: 'Python Syntax or Indentation Error',
      message: 'The interpreter could not parse the Python source file.',
      remediation: 'Inspect the line and caret reported in the traceback.',
    };
  }

  if (/OSError:.*(?:Errno 138|socket|Address already in use|Permission denied)|NotImplementedError.*subprocess|Cannot fork/i.test(stderr)) {
    return {
      category: 'socket_unsupported',
      title: 'OS Socket or Subprocess Unsupported in Browser WASM',
      message: 'Pyodide cannot bind raw TCP/UDP server sockets or spawn OS subprocesses.',
      remediation: 'Use local WSGI/ASGI in-process handler preview mode for web handlers instead of app.run() or uvicorn.',
    };
  }

  if (/FAILED\s+.*\.py::|=+\s*FAILURES\s*=+/.test(stderr)) {
    return {
      category: 'pytest_failure',
      title: 'pytest Reported Test Failures',
      message: 'One or more automated Python tests failed.',
      remediation: 'Review assertion diffs above and re-run the targeted test file.',
    };
  }

  if (/MemoryError/.test(stderr)) {
    return {
      category: 'memory_error',
      title: 'Pyodide WebAssembly Memory Limit Reached',
      message: 'The workload exceeded available browser WASM heap memory.',
      remediation: 'Reduce dataset batch size, close unused Matplotlib figures, or reset the Python worker.',
    };
  }

  if (/Traceback \(most recent call last\):/.test(stderr)) {
    return {
      category: 'runtime_error',
      title: 'Python Runtime Exception',
      message: 'Unhandled exception raised during script execution.',
      remediation: 'Check the innermost frame of the traceback above.',
    };
  }

  return null;
}

export function parsePytestSummary(output: string): {
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
} | null {
  if (!output) return null;
  const lines = output.split(/\r?\n/);
  const summaryLine = [...lines].reverse().find((l) => /\b\d+\s+(?:passed|failed|error|skipped)\b/i.test(l));
  if (!summaryLine) return null;
  const grab = (pat: RegExp) => {
    const m = pat.exec(summaryLine);
    return m ? Number(m[1]) : 0;
  };
  return {
    passed: grab(/(\d+)\s+passed/i),
    failed: grab(/(\d+)\s+failed/i),
    errors: grab(/(\d+)\s+errors?/i),
    skipped: grab(/(\d+)\s+skipped/i),
  };
}

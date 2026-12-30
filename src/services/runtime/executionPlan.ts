/**
 * Project-Scoped Multi-Runtime Execution Plan Builder (FEATURE-011).
 *
 * Pure and passive: detects executable targets across Node/WebContainer,
 * static HTML, and registered native WASM worker runtimes without booting
 * any engine, downloading assets, touching the network, or executing code.
 *
 * Reuses existing detection utilities:
 * - detectFramework (src/services/import/projectDetection.ts)
 * - detectProjectCommands / getPackageManagerInstallArgs
 * - isStaticPreviewable
 * - runtimePreferencesStore
 * - computeExecutionConfigHash
 */

import type { ProjectFile, ProjectType } from '../../types/files.ts';
import { detectFramework, FRAMEWORK_LABELS } from '../import/projectDetection.ts';
import {
  detectProjectCommands,
  getPackageManagerInstallArgs,
} from '../webcontainer/projectCommandDetection.ts';
import { isStaticPreviewable } from '../webcontainer/staticServerAdapter.ts';
import { computeExecutionConfigHash } from '../webcontainer/runtimeTrust.ts';
import type { NativeRuntimeId } from '../nativeRuntime/types.ts';
import { runtimePreferencesStore } from './runtimePreferences.ts';

export type ExecutionRuntimeId =
  | 'none'
  | 'static-preview'
  | 'webcontainer'
  | `native:${NativeRuntimeId}`
  | 'unsupported';

export type ExecutionTargetRole = 'primary' | 'secondary' | 'optional';

export type ExecutionTargetKind =
  | 'dev-server'
  | 'node-service'
  | 'script'
  | 'compute'
  | 'virtual-http'
  | 'static-preview'
  | 'unsupported';

export interface ExecutionTargetCapabilities {
  devServer: boolean;
  httpHosting: boolean;
  compute: boolean;
  terminal: boolean;
  packages: boolean;
  multiFile: boolean;
  filesystem: boolean;
  persistentSession: boolean;
  shareableContainer: boolean;
  exclusiveAccess: boolean;
}

export interface ExecutionTargetResourceProfile {
  memoryTier: 'low' | 'medium' | 'high' | 'very-high';
  downloadTier: 'none' | 'small' | 'medium' | 'large';
  heavy: boolean;
  requiresCrossOriginIsolation: boolean;
  /** Shared group key when multiple targets reuse one underlying instance (e.g. WebContainer). */
  shareGroup: string | null;
}

export interface ProjectExecutionTarget {
  targetId: string;
  projectId: string;
  generation: number;
  runtimeId: ExecutionRuntimeId;
  adapter: string;
  nativeRuntimeId?: NativeRuntimeId;
  label: string;
  rootDir: string;
  manifestPath?: string;
  entryPoints: string[];
  role: ExecutionTargetRole;
  kind: ExecutionTargetKind;
  packageManager?: 'npm' | 'pnpm' | 'yarn';
  command?: string;
  installArgs?: string[];
  installRequired: boolean;
  capabilities: ExecutionTargetCapabilities;
  trustRequired: boolean;
  trustConfigHash: string;
  dependsOn: string[];
  resource: ExecutionTargetResourceProfile;
  /** Lower number = higher priority (0 explicit, 1 primary, 2 dependent service, 3 secondary, 4 optional). */
  priority: number;
  preferredPort?: number | null;
  evidencePaths: string[];
  warnings: string[];
}

export interface ProjectExecutionPlan {
  projectId: string;
  generation: number;
  frameworkLabel: string;
  targets: ProjectExecutionTarget[];
  primaryTargetId: string | null;
  ambiguousPrimary: boolean;
  isMixedRuntime: boolean;
  isMultiTargetSameRuntime: boolean;
  portConflicts: Array<{ port: number; targetIds: string[]; message: string }>;
  configHash: string;
  builtAt: number;
  executedCode: false;
}

const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  'coverage',
  '.turbo',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'obj',
  '__macosx',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.vite',
]);

const HEAVY_NATIVE_SET = new Set<NativeRuntimeId>([
  'python',
  'wordpress',
  'ruby',
  'dotnet',
  'webr',
  'wasmer',
]);

const PYTHON_MANIFEST_NAMES = new Set([
  'pyproject.toml',
  'requirements.txt',
  'pipfile',
  'setup.py',
  'environment.yml',
]);

const PYTHON_ENTRY_NAMES = new Set([
  'main.py',
  'app.py',
  'run.py',
  'manage.py',
  'server.py',
  'cli.py',
  'compute.py',
  'analyze.py',
  'calc.py',
]);

const NATIVE_ADAPTER_NAMES: Record<NativeRuntimeId, string> = {
  python: 'pyodide',
  micropython: 'micropython-wasm',
  php: 'php-wasm',
  wordpress: 'wordpress-playground',
  jq: 'jq-wasm',
  ruby: 'ruby-wasm',
  wasmer: 'wasmer-js',
  quickjs: 'quickjs-wasm',
  wasmoon: 'wasmoon',
  fengari: 'fengari',
  webr: 'webr',
  'swi-prolog': 'swi-prolog-wasm',
  dotnet: 'dotnet-wasm',
};

const NATIVE_LABELS: Record<NativeRuntimeId, string> = {
  python: 'Pyodide (Python)',
  micropython: 'MicroPython WASM',
  php: 'PHP-WASM',
  wordpress: 'WordPress Playground',
  jq: 'jq WASM',
  ruby: 'Ruby.wasm',
  wasmer: 'Wasmer JS',
  quickjs: 'QuickJS',
  wasmoon: 'Wasmoon (Lua)',
  fengari: 'Fengari (Lua)',
  webr: 'WebR (R)',
  'swi-prolog': 'SWI-Prolog',
  dotnet: '.NET WASM',
};

function normalizePath(raw: string): string {
  return (raw || '').replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

function dirOf(cleanPath: string): string {
  const idx = cleanPath.lastIndexOf('/');
  return idx === -1 ? '' : cleanPath.slice(0, idx);
}

function baseOf(cleanPath: string): string {
  const idx = cleanPath.lastIndexOf('/');
  return idx === -1 ? cleanPath : cleanPath.slice(idx + 1);
}

export function isIgnoredRuntimePath(rawPath: string): boolean {
  const clean = normalizePath(rawPath);
  if (!clean) return true;
  const parts = clean.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (IGNORED_SEGMENTS.has(parts[i].toLowerCase())) return true;
  }
  const base = parts[parts.length - 1].toLowerCase();
  return base === '.ds_store' || base === 'thumbs.db';
}

function extractPortFromCommand(command: string, files: ProjectFile[], rootDir: string): number | null {
  const cliMatch = /(?:--port|-p)(?:=|\s+)(\d{2,5})\b/.exec(command) || /PORT=(\d{2,5})\b/.exec(command);
  if (cliMatch) {
    const p = Number(cliMatch[1]);
    if (p >= 1 && p <= 65535) return p;
  }
  const prefix = rootDir ? `${rootDir}/` : '';
  const viteCfg = files.find((f) => {
    const clean = normalizePath(f.path).toLowerCase();
    return clean === `${prefix.toLowerCase()}vite.config.js` || clean === `${prefix.toLowerCase()}vite.config.ts` || clean === `${prefix.toLowerCase()}vite.config.mjs`;
  });
  if (viteCfg?.content) {
    const cfgMatch = /\bport\s*:\s*(\d{2,5})\b/.exec(viteCfg.content);
    if (cfgMatch) {
      const p = Number(cfgMatch[1]);
      if (p >= 1 && p <= 65535) return p;
    }
  }
  return null;
}

function makeNativeCapabilities(runtimeId: NativeRuntimeId): ExecutionTargetCapabilities {
  const isVirtualHttp = runtimeId === 'php' || runtimeId === 'wordpress';
  return {
    devServer: false,
    httpHosting: isVirtualHttp,
    compute: true,
    terminal: false,
    packages: runtimeId === 'python' || runtimeId === 'wordpress',
    multiFile: runtimeId === 'python' || runtimeId === 'php' || runtimeId === 'wordpress' || runtimeId === 'ruby' || runtimeId === 'dotnet',
    filesystem: runtimeId === 'python' || runtimeId === 'php' || runtimeId === 'wordpress' || runtimeId === 'ruby',
    persistentSession: runtimeId === 'python' || runtimeId === 'php' || runtimeId === 'wordpress' || runtimeId === 'webr',
    shareableContainer: false,
    exclusiveAccess: false,
  };
}

function makeWebContainerCapabilities(isServer: boolean): ExecutionTargetCapabilities {
  return {
    devServer: isServer,
    httpHosting: isServer,
    compute: true,
    terminal: true,
    packages: true,
    multiFile: true,
    filesystem: true,
    persistentSession: true,
    shareableContainer: true,
    exclusiveAccess: false,
  };
}

function detectNodeTargets(
  projectId: string,
  generation: number,
  cleanFiles: ProjectFile[],
  configHash: string,
  dependencies?: Record<string, string>,
): ProjectExecutionTarget[] {
  const targets: ProjectExecutionTarget[] = [];
  const pkgFiles = cleanFiles
    .filter((f) => {
      const lower = f.path.toLowerCase();
      return lower === 'package.json' || (lower.endsWith('/package.json') && f.path.split('/').length <= 4);
    })
    .sort((a, b) => a.path.localeCompare(b.path));

  for (const pkgFile of pkgFiles) {
    const rootDir = dirOf(pkgFile.path);
    const prefix = rootDir ? `${rootDir}/` : '';
    const scopedFiles = rootDir
      ? cleanFiles
          .filter((f) => f.path.startsWith(prefix))
          .map((f) => ({ ...f, path: f.path.slice(prefix.length) }))
      : cleanFiles;

    let parsed: {
      name?: string;
      scripts?: Record<string, unknown>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      workspaces?: unknown;
    } = {};
    let parseError: string | null = null;
    try {
      parsed = JSON.parse(pkgFile.content || '{}') as typeof parsed;
    } catch (err) {
      parseError = err instanceof Error ? err.message : 'Invalid package.json';
    }

    const scripts = parsed?.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {};
    const hasRootExtraDeps = rootDir === '' && Boolean(dependencies && Object.keys(dependencies).length > 0);
    const hasDev = typeof scripts.dev === 'string' && scripts.dev.trim().length > 0;
    const hasStart = typeof scripts.start === 'string' && scripts.start.trim().length > 0;
    const hasServe = typeof scripts.serve === 'string' && scripts.serve.trim().length > 0;
    const hasWorkspaces = Boolean(parsed?.workspaces);
    const cmdInfo = detectProjectCommands(scopedFiles);

    // Skip pure workspace root package.json that has no runnable script when nested packages exist
    if (
      rootDir === '' &&
      pkgFiles.length > 1 &&
      !hasDev &&
      !hasStart &&
      !hasServe &&
      !parseError &&
      (hasWorkspaces || !cmdInfo.devCommand)
    ) {
      continue;
    }

    const isRoot = rootDir === '';
    const hasRunnableServer = Boolean(cmdInfo.devCommand || hasDev || hasStart || hasServe);
    const isUnsupported = cmdInfo.executionKind === 'unsupported';
    const isServer = !isUnsupported && (hasRunnableServer || cmdInfo.executionKind === 'dev-server');
    const isBackend =
      Boolean(parsed.dependencies?.express || parsed.dependencies?.fastify || parsed.dependencies?.koa || parsed.dependencies?.hono || parsed.dependencies?.['@nestjs/core']) ||
      /(?:^|\/)(?:api|server|backend)$/i.test(rootDir);

    const command = cmdInfo.devCommand ?? (hasDev ? `${cmdInfo.packageManager} run dev` : hasStart ? `${cmdInfo.packageManager} start` : hasServe ? `${cmdInfo.packageManager} run serve` : undefined);
    const rawScriptBody = hasDev
      ? String(scripts.dev)
      : hasStart
        ? String(scripts.start)
        : hasServe
          ? String(scripts.serve)
          : '';
    const targetId = isRoot ? 'wc:root' : `wc:${rootDir}`;
    const pkgName = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : rootDir || 'root';
    const label = isRoot ? pkgName : `${pkgName} (${rootDir})`;
    const entryPoints = scopedFiles
      .filter((f) => /^(?:index\.html|src\/main\.[jt]sx?|src\/index\.[jt]sx?|server\.[cm]?[jt]s|index\.[cm]?[jt]s)$/i.test(f.path))
      .map((f) => `${prefix}${f.path}`)
      .slice(0, 4);

    const warnings: string[] = [];
    if (parseError) warnings.push(`Invalid ${pkgFile.path}: ${parseError}`);
    if (cmdInfo.runtimeWarning) warnings.push(cmdInfo.runtimeWarning);

    const installRequired =
      Boolean(
        Object.keys(parsed.dependencies || {}).length > 0 ||
          Object.keys(parsed.devDependencies || {}).length > 0 ||
          hasRootExtraDeps,
      );

    targets.push({
      targetId,
      projectId,
      generation,
      runtimeId: isUnsupported ? 'unsupported' : 'webcontainer',
      adapter: isUnsupported ? 'none' : 'webcontainer',
      label,
      rootDir,
      manifestPath: pkgFile.path,
      entryPoints,
      role: 'secondary',
      kind: isUnsupported ? 'unsupported' : isBackend ? 'node-service' : isServer ? 'dev-server' : 'script',
      packageManager: cmdInfo.packageManager,
      command,
      installArgs:
        cmdInfo.installArgs ||
        getPackageManagerInstallArgs(cmdInfo.packageManager, cmdInfo.packageManagerVersion),
      installRequired,
      capabilities: isUnsupported
        ? {
            devServer: false,
            httpHosting: false,
            compute: false,
            terminal: false,
            packages: false,
            multiFile: false,
            filesystem: false,
            persistentSession: false,
            shareableContainer: false,
            exclusiveAccess: false,
          }
        : makeWebContainerCapabilities(isServer),
      trustRequired: !isUnsupported,
      trustConfigHash: configHash,
      dependsOn: [],
      resource: {
        memoryTier: isUnsupported ? 'low' : 'high',
        downloadTier: isUnsupported ? 'none' : 'large',
        heavy: !isUnsupported,
        requiresCrossOriginIsolation: !isUnsupported,
        shareGroup: isUnsupported ? null : `webcontainer:${projectId}`,
      },
      priority: 3,
      preferredPort: command ? extractPortFromCommand(`${command} ${rawScriptBody}`, cleanFiles, rootDir) : null,
      evidencePaths: [pkgFile.path, ...entryPoints],
      warnings,
    });
  }

  return targets;
}

function detectPythonTargets(
  projectId: string,
  generation: number,
  cleanFiles: ProjectFile[],
  configHash: string,
  hasNodeTargets: boolean,
  primaryFw: string,
): ProjectExecutionTarget[] {
  const targets: ProjectExecutionTarget[] = [];
  const pythonDirs = new Map<string, { manifest?: string; entries: string[]; allPy: string[] }>();

  for (const file of cleanFiles) {
    const baseLower = baseOf(file.path).toLowerCase();
    const dir = dirOf(file.path);
    const isManifest = PYTHON_MANIFEST_NAMES.has(baseLower);
    const isPy = baseLower.endsWith('.py');
    if (!isManifest && !isPy) continue;

    // Group under the directory of the manifest or entry script (collapse src/ subdirs only when root has a manifest later)
    let bucket = pythonDirs.get(dir);
    if (!bucket) {
      bucket = { entries: [], allPy: [] };
      pythonDirs.set(dir, bucket);
    }
    if (isManifest && !bucket.manifest) bucket.manifest = file.path;
    if (isPy) {
      bucket.allPy.push(file.path);
      if (PYTHON_ENTRY_NAMES.has(baseLower)) {
        bucket.entries.push(file.path);
      }
    }
  }

  // Merge child .py files into parent Python manifest dir so we don't emit duplicate targets
  const manifestDirs = Array.from(pythonDirs.entries())
    .filter(([, info]) => Boolean(info.manifest))
    .map(([dir]) => dir)
    .sort((a, b) => b.length - a.length);

  for (const [dir, info] of Array.from(pythonDirs.entries())) {
    if (info.manifest) continue;
    const owner = manifestDirs.find((md) => md === '' || dir.startsWith(`${md}/`));
    if (owner !== undefined) {
      const target = pythonDirs.get(owner)!;
      target.allPy.push(...info.allPy);
      target.entries.push(...info.entries);
      pythonDirs.delete(dir);
    }
  }

  const sortedDirs = Array.from(pythonDirs.entries()).sort(([a], [b]) => a.localeCompare(b));
  for (const [dir, info] of sortedDirs) {
    const hasManifest = Boolean(info.manifest);
    const hasExplicitEntry = info.entries.length > 0;
    const isStandalonePythonProject = !hasNodeTargets && primaryFw === 'python';

    // Never auto-activate Python solely because a stray .py file extension exists
    // alongside a Node project without manifest or recognized entry point.
    if (!hasManifest && !hasExplicitEntry && !isStandalonePythonProject) {
      continue;
    }

    const isMicroPython =
      cleanFiles.some((f) => dirOf(f.path) === dir && baseOf(f.path).toLowerCase() === 'micropython.json') ||
      info.entries.some((ep) => {
        const match = cleanFiles.find((f) => f.path === ep);
        return Boolean(match?.content && /#\s*runtime:\s*micropython/i.test(match.content));
      });
    const nativeId: NativeRuntimeId = isMicroPython ? 'micropython' : 'python';

    const targetId = dir ? `native:${nativeId}:${dir}` : `native:${nativeId}:root`;
    const entryPoints = (info.entries.length > 0 ? info.entries : info.allPy.slice(0, 1)).sort();
    const label = dir ? `${NATIVE_LABELS[nativeId]} (${dir})` : NATIVE_LABELS[nativeId];
    const warnings: string[] = [
      'Python executes in an isolated Pyodide WebAssembly worker (compute only; raw TCP/WSGI/ASGI sockets are not hosted).',
    ];
    if (!hasManifest && hasNodeTargets) {
      warnings.push('Detected from explicit Python entrypoint script without requirements.txt/pyproject.toml.');
    }

    targets.push({
      targetId,
      projectId,
      generation,
      runtimeId: `native:${nativeId}`,
      adapter: NATIVE_ADAPTER_NAMES[nativeId],
      nativeRuntimeId: nativeId,
      label,
      rootDir: dir,
      manifestPath: info.manifest,
      entryPoints,
      role: hasNodeTargets ? (hasManifest ? 'secondary' : 'optional') : 'primary',
      kind: 'compute',
      installRequired: false,
      capabilities: makeNativeCapabilities(nativeId),
      trustRequired: true,
      trustConfigHash: configHash,
      dependsOn: [],
      resource: {
        memoryTier: HEAVY_NATIVE_SET.has(nativeId) ? 'high' : 'low',
        downloadTier: HEAVY_NATIVE_SET.has(nativeId) ? 'large' : 'small',
        heavy: HEAVY_NATIVE_SET.has(nativeId),
        requiresCrossOriginIsolation: false,
        shareGroup: null,
      },
      priority: hasNodeTargets ? (hasManifest ? 3 : 4) : 1,
      preferredPort: null,
      evidencePaths: Array.from(new Set([...(info.manifest ? [info.manifest] : []), ...entryPoints])),
      warnings,
    });
  }

  return targets;
}

function detectOtherNativeTargets(
  projectId: string,
  generation: number,
  cleanFiles: ProjectFile[],
  configHash: string,
  hasPrimaryTargets: boolean,
  primaryFw: string,
): ProjectExecutionTarget[] {
  const targets: ProjectExecutionTarget[] = [];
  const lowerPaths = cleanFiles.map((f) => f.path.toLowerCase());

  const addSingle = (
    nativeId: NativeRuntimeId,
    dir: string,
    manifestPath: string | undefined,
    entryPoints: string[],
    role: ExecutionTargetRole,
  ) => {
    const targetId = dir ? `native:${nativeId}:${dir}` : `native:${nativeId}:root`;
    if (targets.some((t) => t.targetId === targetId)) return;
    targets.push({
      targetId,
      projectId,
      generation,
      runtimeId: `native:${nativeId}`,
      adapter: NATIVE_ADAPTER_NAMES[nativeId],
      nativeRuntimeId: nativeId,
      label: dir ? `${NATIVE_LABELS[nativeId]} (${dir})` : NATIVE_LABELS[nativeId],
      rootDir: dir,
      manifestPath,
      entryPoints,
      role,
      kind: nativeId === 'php' || nativeId === 'wordpress' ? 'virtual-http' : 'compute',
      installRequired: false,
      capabilities: makeNativeCapabilities(nativeId),
      trustRequired: true,
      trustConfigHash: configHash,
      dependsOn: [],
      resource: {
        memoryTier: HEAVY_NATIVE_SET.has(nativeId) ? 'high' : 'low',
        downloadTier: HEAVY_NATIVE_SET.has(nativeId) ? 'large' : 'small',
        heavy: HEAVY_NATIVE_SET.has(nativeId),
        requiresCrossOriginIsolation: nativeId === 'wasmer',
        shareGroup: null,
      },
      priority: role === 'primary' ? 1 : role === 'secondary' ? 3 : 4,
      preferredPort: null,
      evidencePaths: Array.from(new Set([...(manifestPath ? [manifestPath] : []), ...entryPoints])),
      warnings: [],
    });
  };

  // WordPress / PHP (manifest or explicit entry)
  const wpMarker = cleanFiles.find((f) => {
    const l = f.path.toLowerCase();
    return l === 'wp-config.php' || l === 'wp-load.php' || l === 'blueprint.json' || l.startsWith('wp-content/');
  });
  if (wpMarker || primaryFw === 'wordpress') {
    addSingle(
      'wordpress',
      wpMarker ? dirOf(wpMarker.path) : '',
      wpMarker?.path,
      wpMarker ? [wpMarker.path] : [],
      hasPrimaryTargets ? 'secondary' : 'primary',
    );
  } else {
    const composer = cleanFiles.find((f) => baseOf(f.path).toLowerCase() === 'composer.json');
    const phpEntry = cleanFiles.find((f) => baseOf(f.path).toLowerCase() === 'index.php');
    if (composer || phpEntry || (!hasPrimaryTargets && primaryFw === 'php')) {
      const ref = composer ?? phpEntry;
      addSingle(
        'php',
        ref ? dirOf(ref.path) : '',
        composer?.path,
        phpEntry ? [phpEntry.path] : [],
        hasPrimaryTargets ? 'secondary' : 'primary',
      );
    }
  }

  // jq-wasm: only detect if standalone jq project or paired with a JSON input file
  const jqFiles = cleanFiles.filter((f) => f.path.toLowerCase().endsWith('.jq'));
  const hasJsonInput = lowerPaths.some((p) => p.endsWith('.json') && !p.endsWith('package.json') && !p.endsWith('package-lock.json'));
  if (jqFiles.length > 0 && (!hasPrimaryTargets || primaryFw === 'jq' || hasJsonInput)) {
    const firstJq = jqFiles[0];
    addSingle(
      'jq',
      dirOf(firstJq.path),
      undefined,
      [firstJq.path],
      hasPrimaryTargets ? 'optional' : 'primary',
    );
  }

  // Ruby (Gemfile / config.ru / standalone)
  const gemfile = cleanFiles.find((f) => {
    const b = baseOf(f.path).toLowerCase();
    return b === 'gemfile' || b === 'config.ru';
  });
  if (gemfile || (!hasPrimaryTargets && primaryFw === 'ruby')) {
    addSingle(
      'ruby',
      gemfile ? dirOf(gemfile.path) : '',
      gemfile?.path,
      gemfile ? [gemfile.path] : [],
      hasPrimaryTargets ? 'secondary' : 'primary',
    );
  }

  // .NET WASM
  const dotnetMarker = cleanFiles.find((f) => {
    const l = f.path.toLowerCase();
    return l.endsWith('.csproj') || /(?:^|\/)_framework\/(?:blazor|dotnet)\.boot\.json$/i.test(l);
  });
  if (dotnetMarker || (!hasPrimaryTargets && primaryFw === 'dotnet')) {
    addSingle(
      'dotnet',
      dotnetMarker ? dirOf(dotnetMarker.path) : '',
      dotnetMarker?.path,
      dotnetMarker ? [dotnetMarker.path] : [],
      hasPrimaryTargets ? 'secondary' : 'primary',
    );
  }

  // WebR / Lua / SWI-Prolog only when standalone (no Node primary) so stray extensions never auto-boot
  if (!hasPrimaryTargets) {
    if (primaryFw === 'webr' || lowerPaths.some((p) => p.endsWith('.r') || p.endsWith('.rmd'))) {
      const ref = cleanFiles.find((f) => /\.(r|rmd)$/i.test(f.path));
      addSingle('webr', ref ? dirOf(ref.path) : '', undefined, ref ? [ref.path] : [], 'primary');
    } else if (primaryFw === 'swi-prolog' || lowerPaths.some((p) => p.endsWith('.pl') || p.endsWith('.prolog'))) {
      const ref = cleanFiles.find((f) => /\.(pl|prolog)$/i.test(f.path));
      addSingle('swi-prolog', ref ? dirOf(ref.path) : '', undefined, ref ? [ref.path] : [], 'primary');
    } else if (primaryFw === 'fengari' || primaryFw === 'wasmoon' || lowerPaths.some((p) => p.endsWith('.lua'))) {
      const ref = cleanFiles.find((f) => pEndsWithLua(f.path));
      const id: NativeRuntimeId = primaryFw === 'fengari' ? 'fengari' : 'wasmoon';
      addSingle(id, ref ? dirOf(ref.path) : '', undefined, ref ? [ref.path] : [], 'primary');
    } else if (primaryFw === 'wasmer') {
      const ref = cleanFiles.find((f) => f.path.toLowerCase().endsWith('.wasm'));
      addSingle('wasmer', ref ? dirOf(ref.path) : '', undefined, ref ? [ref.path] : [], 'primary');
    } else if (primaryFw === 'quickjs') {
      addSingle('quickjs', '', undefined, [], 'primary');
    }
  }

  return targets;
}

function pEndsWithLua(path: string): boolean {
  return path.toLowerCase().endsWith('.lua');
}

export function buildProjectExecutionPlan(options: {
  projectId: string;
  generation: number;
  files: ProjectFile[];
  dependencies?: Record<string, string>;
  projectType?: ProjectType;
  preferredPrimaryTargetId?: string | null;
}): ProjectExecutionPlan {
  const { projectId, generation, files, dependencies, projectType } = options;
  const configHash = computeExecutionConfigHash(files || []);

  // Filter ignored generated, vendored, dependency, cache, and build-output dirs
  const cleanFiles: ProjectFile[] = (files || [])
    .filter((f) => f && f.path && !isIgnoredRuntimePath(f.path))
    .map((f) => ({ ...f, path: normalizePath(f.path) }));

  if (cleanFiles.length === 0) {
    return {
      projectId,
      generation,
      frameworkLabel: 'Empty Project',
      targets: [],
      primaryTargetId: null,
      ambiguousPrimary: false,
      isMixedRuntime: false,
      isMultiTargetSameRuntime: false,
      portConflicts: [],
      configHash,
      builtAt: Date.now(),
      executedCode: false,
    };
  }

  const fw = detectFramework(cleanFiles);
  const frameworkLabel = FRAMEWORK_LABELS[fw.primaryFramework] || fw.displayName || 'Project';
  const hasContainerConfig = cleanFiles.some((f) =>
    /(?:^|\/)(?:dockerfile|docker-compose\.ya?ml)$/i.test(f.path),
  );

  // Unsupported container-only project without browser-runnable targets
  const nodeTargets = hasContainerConfig
    ? []
    : detectNodeTargets(projectId, generation, cleanFiles, configHash, dependencies);
  const pythonTargets = hasContainerConfig
    ? []
    : detectPythonTargets(
        projectId,
        generation,
        cleanFiles,
        configHash,
        nodeTargets.length > 0,
        fw.primaryFramework,
      );
  const otherNativeTargets = hasContainerConfig
    ? []
    : detectOtherNativeTargets(
        projectId,
        generation,
        cleanFiles,
        configHash,
        nodeTargets.length > 0 || pythonTargets.length > 0,
        fw.primaryFramework,
      );

  let targets: ProjectExecutionTarget[] = [
    ...nodeTargets,
    ...pythonTargets,
    ...otherNativeTargets,
  ];

  // Static HTML fallback when no manifest / Node / native targets exist
  if (targets.length === 0 && !hasContainerConfig) {
    const staticOk =
      !(dependencies && Object.keys(dependencies).length > 0) &&
      isStaticPreviewable(cleanFiles, projectType);
    if (staticOk) {
      const htmlEntry = cleanFiles.find((f) => baseOf(f.path).toLowerCase() === 'index.html')?.path;
      targets = [
        {
          targetId: 'static:root',
          projectId,
          generation,
          runtimeId: 'static-preview',
          adapter: 'static-preview',
          label: 'Static Preview',
          rootDir: '',
          entryPoints: htmlEntry ? [htmlEntry] : [],
          role: 'primary',
          kind: 'static-preview',
          installRequired: false,
          capabilities: {
            devServer: false,
            httpHosting: false,
            compute: false,
            terminal: false,
            packages: false,
            multiFile: true,
            filesystem: false,
            persistentSession: false,
            shareableContainer: false,
            exclusiveAccess: false,
          },
          trustRequired: false,
          trustConfigHash: configHash,
          dependsOn: [],
          resource: {
            memoryTier: 'low',
            downloadTier: 'none',
            heavy: false,
            requiresCrossOriginIsolation: false,
            shareGroup: null,
          },
          priority: 1,
          preferredPort: null,
          evidencePaths: htmlEntry ? [htmlEntry] : [],
          warnings: [],
        },
      ];
    } else if (fw.runtimeSupport === 'unsupported' || hasContainerConfig) {
      const reason =
        fw.warnings?.[0] ||
        `No browser runtime is available for ${frameworkLabel}. Source editing, persistence, Git, and ZIP export remain active.`;
      targets = [
        {
          targetId: 'unsupported:root',
          projectId,
          generation,
          runtimeId: 'unsupported',
          adapter: 'none',
          label: frameworkLabel,
          rootDir: '',
          entryPoints: [],
          role: 'primary',
          kind: 'unsupported',
          installRequired: false,
          capabilities: {
            devServer: false,
            httpHosting: false,
            compute: false,
            terminal: false,
            packages: false,
            multiFile: false,
            filesystem: false,
            persistentSession: false,
            shareableContainer: false,
            exclusiveAccess: false,
          },
          trustRequired: false,
          trustConfigHash: configHash,
          dependsOn: [],
          resource: {
            memoryTier: 'low',
            downloadTier: 'none',
            heavy: false,
            requiresCrossOriginIsolation: false,
            shareGroup: null,
          },
          priority: 4,
          preferredPort: null,
          evidencePaths: [],
          warnings: [reason],
        },
      ];
    }
  }

  // Handle Dockerfile/docker-compose explicit unsupported
  if (targets.length === 0 && hasContainerConfig) {
    targets = [
      {
        targetId: 'unsupported:container',
        projectId,
        generation,
        runtimeId: 'unsupported',
        adapter: 'none',
        label: 'Docker / Native Container',
        rootDir: '',
        entryPoints: [],
        role: 'primary',
        kind: 'unsupported',
        installRequired: false,
        capabilities: {
          devServer: false,
          httpHosting: false,
          compute: false,
          terminal: false,
          packages: false,
          multiFile: false,
          filesystem: false,
          persistentSession: false,
          shareableContainer: false,
          exclusiveAccess: false,
        },
        trustRequired: false,
        trustConfigHash: configHash,
        dependsOn: [],
        resource: {
          memoryTier: 'low',
          downloadTier: 'none',
          heavy: false,
          requiresCrossOriginIsolation: false,
          shareGroup: null,
        },
        priority: 4,
        preferredPort: null,
        evidencePaths: [],
        warnings: ['Dockerfile/docker-compose requires a container host and cannot execute directly in browser-only mode.'],
      },
    ];
  }

  // Resolve persisted primary target choice (validated against detected targets)
  const prefLookup = runtimePreferencesStore.resolvePreference({
    projectId,
    targetId: '__primary__',
    currentConfigHash: configHash,
  });
  const candidatePrimaryId =
    options.preferredPrimaryTargetId ??
    (prefLookup.preference?.engineId ? prefLookup.preference.engineId : null);

  let primaryTargetId: string | null = null;
  let ambiguousPrimary = false;

  const runnableTargets = targets.filter((t) => t.runtimeId !== 'unsupported');
  if (candidatePrimaryId && runnableTargets.some((t) => t.targetId === candidatePrimaryId)) {
    primaryTargetId = candidatePrimaryId;
  } else if (runnableTargets.length === 1) {
    primaryTargetId = runnableTargets[0].targetId;
  } else if (runnableTargets.length > 1) {
    const rootWc = runnableTargets.find((t) => t.targetId === 'wc:root');
    const nestedWcServers = runnableTargets.filter(
      (t) => t.runtimeId === 'webcontainer' && (t.kind === 'dev-server' || t.kind === 'node-service'),
    );
    if (rootWc) {
      primaryTargetId = rootWc.targetId;
    } else if (nestedWcServers.length > 1) {
      // Multiple nested Node apps with no root manifest -> ambiguous until user selects
      primaryTargetId = nestedWcServers[0].targetId;
      ambiguousPrimary = true;
    } else if (nestedWcServers.length === 1) {
      primaryTargetId = nestedWcServers[0].targetId;
    } else {
      primaryTargetId = runnableTargets[0].targetId;
    }
  } else if (targets.length > 0) {
    primaryTargetId = targets[0].targetId;
  }

  // Assign roles and scheduling priorities deterministically
  targets = targets.map((t) => {
    const isPrimary = t.targetId === primaryTargetId;
    if (isPrimary) {
      return { ...t, role: 'primary' as const, priority: 1 };
    }
    if (t.runtimeId === 'unsupported') {
      return { ...t, role: 'optional' as const, priority: 4 };
    }
    const isOptional = t.role === 'optional';
    return {
      ...t,
      role: isOptional ? ('optional' as const) : ('secondary' as const),
      priority: isOptional ? 4 : t.dependsOn.length > 0 ? 2 : 3,
    };
  });

  // Sort deterministically: priority ascending, then targetId
  targets.sort((a, b) => a.priority - b.priority || a.targetId.localeCompare(b.targetId));

  // Detect port conflicts across runnable WebContainer server targets
  const portMap = new Map<number, string[]>();
  for (const t of targets) {
    if (t.preferredPort && t.runtimeId === 'webcontainer') {
      const list = portMap.get(t.preferredPort) ?? [];
      list.push(t.targetId);
      portMap.set(t.preferredPort, list);
    }
  }
  const portConflicts: ProjectExecutionPlan['portConflicts'] = [];
  for (const [port, ids] of portMap.entries()) {
    if (ids.length > 1) {
      portConflicts.push({
        port,
        targetIds: ids,
        message: `Targets ${ids.join(', ')} both declare port ${port}. Configure distinct ports before running both simultaneously.`,
      });
    }
  }

  const distinctRuntimes = new Set(runnableTargets.map((t) => t.runtimeId));
  const countsByRuntime = new Map<string, number>();
  for (const t of runnableTargets) {
    countsByRuntime.set(t.runtimeId, (countsByRuntime.get(t.runtimeId) ?? 0) + 1);
  }
  const isMultiTargetSameRuntime = Array.from(countsByRuntime.values()).some((c) => c > 1);

  return {
    projectId,
    generation,
    frameworkLabel,
    targets,
    primaryTargetId,
    ambiguousPrimary,
    isMixedRuntime: distinctRuntimes.size > 1,
    isMultiTargetSameRuntime,
    portConflicts,
    configHash,
    builtAt: Date.now(),
    executedCode: false,
  };
}

/**
 * Persists a validated user choice for the primary executable target without
 * modifying any user source files.
 */
export function persistPrimaryTargetChoice(
  projectId: string,
  targetId: string,
  files: ProjectFile[],
): void {
  runtimePreferencesStore.setPreference({
    projectId,
    targetId: '__primary__',
    engineId: targetId,
    configHash: computeExecutionConfigHash(files),
    source: 'user-override',
  });
}

import type { ProjectFile } from '../../types/files';
import {
  detectFramework,
  type FrameworkDetectionResult,
  type ManifestEntry,
} from '../import/projectDetection';

export type PackageManagerType = 'npm' | 'pnpm' | 'yarn';
export type PackageManagerSource = 'packageManager-field' | 'lockfile' | 'default';
export type RuntimeAvailability = 'native' | 'experimental' | 'fallback_required' | 'unavailable';
export type CompatibilityStatus =
  | 'fully_supported'
  | 'partially_supported'
  | 'conflict_detected'
  | 'unsupported_version';
export type ProjectExecutionKind =
  | 'dev-server'
  | 'static-preview'
  | 'test-runner'
  | 'cli-only'
  | 'missing-script'
  | 'unsupported';

export interface ProjectCommandInfo {
  packageManager: PackageManagerType;
  packageManagerSource: PackageManagerSource;
  packageManagerVersion?: string | null;
  runtimeAvailability: RuntimeAvailability;
  compatibilityStatus: CompatibilityStatus;
  runtimeWarning?: string | null;
  hasManifest: boolean;
  hasValidManifest: boolean;
  manifestParseError?: string | null;
  executionKind: ProjectExecutionKind;
  packageJson: Record<string, unknown> | null;
  scripts: Record<string, string>;
  devCommand: string | null;
  buildCommand: string | null;
  testCommand: string | null;
  typecheckCommand: string | null;
  installCommand: string;
  installArgs: string[];
  isStaticProject: boolean;
  isWorkspace: boolean;
  workspaceGlobs: string[];
  envFiles: string[];
  hasLockfile: boolean;
  detectedLockfile: string | null;
  hasConflictingLockfiles: boolean;
  conflicts: string[];
  lockfiles: string[];
  scriptCommand: (scriptName: string) => string;
  workspaceCommand: (workspacePkg: string, scriptName: string) => string;
  supportedActions: Array<'install' | 'dev' | 'build' | 'test' | 'typecheck'>;
  frameworkInfo?: FrameworkDetectionResult;
}

/**
 * Returns package-manager-specific arguments for dependency installation.
 * Never passes npm-specific arguments (e.g. --no-audit, --cache) to Yarn or pnpm.
 */
export function getPackageManagerInstallArgs(
  packageManager: PackageManagerType,
  version?: string | null
): string[] {
  switch (packageManager) {
    case 'yarn': {
      const isBerry = Boolean(version && /^[2-9]/.test(version));
      if (isBerry) {
        // Yarn Berry (v2, v3, v4) rejects --prefer-offline, --no-audit, and --cache
        return ['install'];
      }
      // Yarn Classic (v1) supports --prefer-offline and custom cache-folder
      return ['install', '--prefer-offline', '--cache-folder', '/tmp/.yarn-cache'];
    }
    case 'pnpm': {
      // pnpm supports --prefer-offline
      return ['install', '--prefer-offline'];
    }
    case 'npm':
    default: {
      return ['install', '--prefer-offline', '--no-audit', '--cache', '/tmp/.npm-cache'];
    }
  }
}

/**
 * Analyzes project files to determine package manager, available scripts,
 * and appropriate dev/build/install commands without assuming npm or dev script defaults.
 */
export function detectProjectCommands(files: ProjectFile[]): ProjectCommandInfo {
  const filePaths = files.map((f) => (f.path || '').replace(/^\/+/, '').toLowerCase());

  // 1. Detect lockfiles
  const lockfiles: string[] = [];
  if (filePaths.includes('pnpm-lock.yaml') || filePaths.includes('pnpm-lock.yml')) {
    lockfiles.push('pnpm-lock.yaml');
  }
  if (filePaths.includes('yarn.lock')) {
    lockfiles.push('yarn.lock');
  }
  if (filePaths.includes('package-lock.json') || filePaths.includes('npm-shrinkwrap.json')) {
    lockfiles.push('package-lock.json');
  }

  const hasConflictingLockfiles = lockfiles.length > 1;
  const conflicts: string[] = [];
  if (hasConflictingLockfiles) {
    conflicts.push(`Multiple conflicting lockfiles detected: ${lockfiles.join(', ')}`);
  }

  let packageManager: PackageManagerType = 'npm';
  let packageManagerSource: PackageManagerSource = 'default';
  let packageManagerVersion: string | null = null;
  let detectedLockfile: string | null = null;

  // Determine lockfile preference
  if (lockfiles.includes('pnpm-lock.yaml')) {
    packageManager = 'pnpm';
    packageManagerSource = 'lockfile';
    detectedLockfile = 'pnpm-lock.yaml';
  } else if (lockfiles.includes('yarn.lock')) {
    packageManager = 'yarn';
    packageManagerSource = 'lockfile';
    detectedLockfile = 'yarn.lock';
  } else if (lockfiles.includes('package-lock.json')) {
    packageManager = 'npm';
    packageManagerSource = 'lockfile';
    detectedLockfile = 'package-lock.json';
  }

  // 2. Parse package.json
  const manifestFile = files.find((f) => (f.path || '').replace(/^\/+/, '').toLowerCase() === 'package.json');
  let packageJson: Record<string, unknown> | null = null;
  let manifestParseError: string | null = null;
  let runtimeWarning: string | null = null;
  const scripts: Record<string, string> = {};

  if (manifestFile?.content) {
    try {
      packageJson = JSON.parse(manifestFile.content);
      if (packageJson && typeof packageJson === 'object') {
        if ('scripts' in packageJson) {
          const rawScripts = packageJson.scripts as Record<string, unknown>;
          for (const [key, value] of Object.entries(rawScripts || {})) {
            if (typeof value === 'string') {
              scripts[key] = value;
            }
          }
        }

        // Check packageManager field (e.g. "pnpm@8.6.0", "yarn@1.22.19", "npm@10.2.0")
        if (typeof packageJson.packageManager === 'string') {
          const match = packageJson.packageManager.trim().match(/^(npm|pnpm|yarn)(?:@(.*))?$/i);
          if (match) {
            packageManager = match[1].toLowerCase() as PackageManagerType;
            packageManagerSource = 'packageManager-field';
            packageManagerVersion = match[2] || null;

            // Check for conflict between packageManager field and existing lockfiles
            if (packageManager === 'pnpm' && lockfiles.includes('package-lock.json')) {
              conflicts.push('packageManager field specifies pnpm, but project contains package-lock.json');
            } else if (packageManager === 'pnpm' && lockfiles.includes('yarn.lock')) {
              conflicts.push('packageManager field specifies pnpm, but project contains yarn.lock');
            } else if (packageManager === 'yarn' && lockfiles.includes('pnpm-lock.yaml')) {
              conflicts.push('packageManager field specifies yarn, but project contains pnpm-lock.yaml');
            } else if (packageManager === 'yarn' && lockfiles.includes('package-lock.json')) {
              conflicts.push('packageManager field specifies yarn, but project contains package-lock.json');
            } else if (packageManager === 'npm' && lockfiles.includes('pnpm-lock.yaml')) {
              conflicts.push('packageManager field specifies npm, but project contains pnpm-lock.yaml');
            } else if (packageManager === 'npm' && lockfiles.includes('yarn.lock')) {
              conflicts.push('packageManager field specifies npm, but project contains yarn.lock');
            }
          } else if (packageJson.packageManager.trim().length > 0) {
            const declaredPm = packageJson.packageManager.trim().split('@')[0];
            conflicts.push(`Unsupported packageManager "${declaredPm}" declared in package.json`);
          }
        }
      }
    } catch (err) {
      // Invalid JSON — safe fallback with explicit parse diagnostic
      manifestParseError = err instanceof Error ? err.message : 'Invalid JSON in package.json';
      runtimeWarning = `Invalid package.json syntax: ${manifestParseError}`;
    }
  }

  const hasManifest = manifestFile !== undefined;
  const hasValidManifest = Boolean(hasManifest && packageJson !== null && manifestParseError === null);
  const isStaticProject = !hasManifest && files.some((f) => /\.(html|css|js)$/i.test(f.path));

  // Determine runtime availability and compatibility
  let runtimeAvailability: RuntimeAvailability = 'native';
  let compatibilityStatus: CompatibilityStatus = conflicts.length > 0 ? 'conflict_detected' : 'fully_supported';

  if (packageManager === 'yarn') {
    const yarnrcFile = files.find((f) => /^\.?yarnrc(\.ya?ml)?$/i.test((f.path || '').replace(/^\/+/, '')));
    const yarnLockFile = files.find((f) => (f.path || '').replace(/^\/+/, '').toLowerCase() === 'yarn.lock');
    const isYarnBerry = Boolean(
      (packageManagerVersion && /^[2-9]/.test(packageManagerVersion)) ||
      yarnrcFile ||
      (yarnLockFile?.content && (yarnLockFile.content.includes('__metadata:') || /yarn lockfile v[2-9]/i.test(yarnLockFile.content)))
    );

    if (isYarnBerry) {
      if (!packageManagerVersion) {
        packageManagerVersion = '4.0.0';
      }
      const hasNodeLinker = Boolean(
        yarnrcFile?.content && /nodeLinker\s*:\s*["']?node-modules["']?/i.test(yarnrcFile.content)
      );

      if (hasNodeLinker) {
        runtimeAvailability = 'native';
        compatibilityStatus = conflicts.length > 0 ? 'conflict_detected' : 'fully_supported';
        runtimeWarning = conflicts.length > 0 ? conflicts.join('; ') : null;
      } else {
        runtimeAvailability = 'fallback_required';
        compatibilityStatus = 'unsupported_version';
        runtimeWarning =
          'Yarn Berry (v2+) detected. WebContainers require the node-modules linker; Plug\'n\'Play (PnP) virtual file systems are not supported natively without "nodeLinker: node-modules" in .yarnrc.yml.';
      }
    } else {
      runtimeAvailability = 'native';
      if (conflicts.length > 0) {
        compatibilityStatus = 'conflict_detected';
        runtimeWarning = conflicts.join('; ');
      }
    }
  } else if (packageManager === 'pnpm') {
    runtimeAvailability = 'experimental';
    compatibilityStatus = conflicts.length > 0 ? 'conflict_detected' : 'partially_supported';
    runtimeWarning =
      'pnpm project detected. Running pnpm in WebContainers requires @pnpm/wasm, Node.js >= 22.13, and shared WebAssembly memory. npm may be used as a non-destructive fallback without altering pnpm-lock.yaml.';
  } else {
    // npm
    runtimeAvailability = 'native';
    if (conflicts.length > 0) {
      compatibilityStatus = 'conflict_detected';
      runtimeWarning = conflicts.join('; ');
    }
  }

  // 3. Resolve dev command
  let devCommand: string | null = null;
  if (scripts['dev']) {
    devCommand = packageManager === 'npm' ? 'npm run dev' : `${packageManager} dev`;
  } else if (scripts['start:dev']) {
    devCommand = packageManager === 'npm' ? 'npm run start:dev' : `${packageManager} start:dev`;
  } else if (scripts['develop']) {
    devCommand = packageManager === 'npm' ? 'npm run develop' : `${packageManager} develop`;
  } else if (scripts['start']) {
    devCommand = packageManager === 'npm' ? 'npm start' : `${packageManager} start`;
  } else if (scripts['serve']) {
    devCommand = packageManager === 'npm' ? 'npm run serve' : `${packageManager} serve`;
  } else if (scripts['preview']) {
    devCommand = packageManager === 'npm' ? 'npm run preview' : `${packageManager} preview`;
  }

  // 4. Resolve build, test, and typecheck commands
  let buildCommand: string | null = null;
  if (scripts['build']) {
    buildCommand = packageManager === 'npm' ? 'npm run build' : `${packageManager} build`;
  }

  let testCommand: string | null = null;
  if (scripts['test']) {
    testCommand = packageManager === 'npm' ? 'npm test' : `${packageManager} test`;
  }

  const hasTsConfigFile = filePaths.includes('tsconfig.json');
  let typecheckCommand: string | null = null;
  if (scripts['typecheck']) {
    typecheckCommand = packageManager === 'npm' ? 'npm run typecheck' : `${packageManager} typecheck`;
  } else if (scripts['type-check']) {
    typecheckCommand = packageManager === 'npm' ? 'npm run type-check' : `${packageManager} type-check`;
  } else if (hasTsConfigFile && packageJson) {
    const deps = {
      ...((packageJson.dependencies as Record<string, string> | undefined) ?? {}),
      ...((packageJson.devDependencies as Record<string, string> | undefined) ?? {}),
    };
    if ('typescript' in deps) {
      typecheckCommand = 'npx tsc --noEmit';
    }
  }

  // 4b. Detect workspaces & env files (filenames only; never expose secret contents)
  const workspaceGlobs: string[] = [];
  if (Array.isArray(packageJson?.workspaces)) {
    for (const entry of packageJson.workspaces) {
      if (typeof entry === 'string' && entry.trim()) workspaceGlobs.push(entry.trim());
    }
  } else if (
    packageJson?.workspaces &&
    typeof packageJson.workspaces === 'object' &&
    Array.isArray((packageJson.workspaces as { packages?: unknown }).packages)
  ) {
    for (const entry of (packageJson.workspaces as { packages: unknown[] }).packages) {
      if (typeof entry === 'string' && entry.trim()) workspaceGlobs.push(entry.trim());
    }
  }
  const hasWorkspaceConfigFile =
    filePaths.includes('pnpm-workspace.yaml') ||
    filePaths.includes('pnpm-workspace.yml') ||
    filePaths.includes('turbo.json') ||
    filePaths.includes('nx.json') ||
    filePaths.includes('lerna.json');
  const isWorkspace = workspaceGlobs.length > 0 || hasWorkspaceConfigFile;
  const envFiles = files
    .map((f) => (f.path || '').replace(/^\/+/, ''))
    .filter((p) => /(?:^|\/)\.env(?:\.[^/]+)?$/i.test(p));

  // 5. Resolve install command & arguments
  const installArgs = getPackageManagerInstallArgs(packageManager, packageManagerVersion);
  const installCommand = `${packageManager} ${installArgs.join(' ')}`;

  // 6. Detect Framework Metadata
  const manifestEntries: ManifestEntry[] = files.map((f) => ({
    path: (f.path || '').replace(/^\/+/, ''),
    content: f.content,
  }));
  const frameworkInfo = detectFramework(manifestEntries);

  if (frameworkInfo.conflicts.length > 0) {
    for (const conflict of frameworkInfo.conflicts) {
      if (!conflicts.includes(conflict)) {
        conflicts.push(conflict);
      }
    }
  }

  if (frameworkInfo.runtimeSupport === 'not_implemented') {
    const plannedWarning = `Framework runtime for ${frameworkInfo.displayName} is planned for a future milestone (${frameworkInfo.runtimeSupport}).`;
    runtimeWarning = runtimeWarning ? `${runtimeWarning}; ${plannedWarning}` : plannedWarning;
  }

  if (frameworkInfo.primaryFramework === 'nextjs') {
    const devScript = scripts['dev'] || '';
    if (devScript.includes('--turbo')) {
      const turboWarning =
        'Next.js Turbopack (--turbo) is not supported in WebContainers. Use standard "next dev" with Webpack and @next/swc-wasm-nodejs.';
      if (!conflicts.includes(turboWarning)) {
        conflicts.push(turboWarning);
      }
      runtimeWarning = runtimeWarning ? `${runtimeWarning}; ${turboWarning}` : turboWarning;
    }
  } else if (frameworkInfo.primaryFramework === 'astro') {
    // Astro dev server uses Vite and default port 4321
    if (!devCommand && scripts['start']) {
      devCommand = packageManager === 'npm' ? 'npm start' : `${packageManager} start`;
    }
  } else if (frameworkInfo.primaryFramework === 'angular') {
    // Angular CLI uses "npm start" (ng serve) by convention
    if (!devCommand && scripts['start']) {
      devCommand = packageManager === 'npm' ? 'npm start' : `${packageManager} start`;
    }
  }

  // 7. Helpers for arbitrary script & workspace commands
  const scriptCommand = (scriptName: string): string => {
    if (packageManager === 'npm') {
      return ['start', 'test', 'stop', 'restart'].includes(scriptName)
        ? `npm ${scriptName}`
        : `npm run ${scriptName}`;
    }
    return `${packageManager} ${scriptName}`;
  };

  const workspaceCommand = (workspacePkg: string, scriptName: string): string => {
    const safePkg = workspacePkg.trim();
    const safeScript = scriptName.trim();
    if (packageManager === 'pnpm') {
      return `pnpm --filter ${safePkg} ${safeScript}`;
    }
    if (packageManager === 'yarn') {
      return `yarn workspace ${safePkg} ${safeScript}`;
    }
    return `npm run ${safeScript} -w ${safePkg}`;
  };

  // 8. Supported actions and execution classification
  const supportedActions: Array<'install' | 'dev' | 'build' | 'test' | 'typecheck'> = ['install'];
  if (devCommand) supportedActions.push('dev');
  if (buildCommand) supportedActions.push('build');
  if (testCommand) supportedActions.push('test');
  if (typecheckCommand) supportedActions.push('typecheck');

  const allDeps = {
    ...((packageJson?.dependencies as Record<string, string> | undefined) ?? {}),
    ...((packageJson?.devDependencies as Record<string, string> | undefined) ?? {}),
  };
  const isTestRunner = Boolean(
    hasValidManifest &&
      scripts['test'] &&
      !devCommand &&
      ('vitest' in allDeps || 'jest' in allDeps || 'mocha' in allDeps || /\b(vitest|jest|mocha)\b/i.test(scripts['test'])),
  );

  const isWasmNativeRuntime = ['python', 'php', 'wordpress', 'jq'].includes(frameworkInfo.primaryFramework);
  let executionKind: ProjectExecutionKind;
  if (
    compatibilityStatus === 'unsupported_version' ||
    frameworkInfo.runtimeSupport === 'not_implemented' ||
    frameworkInfo.runtimeSupport === 'unsupported' ||
    isWasmNativeRuntime
  ) {
    executionKind = 'unsupported';
    if (!runtimeWarning && frameworkInfo.warnings.length > 0) {
      runtimeWarning = frameworkInfo.warnings[0];
    }
  } else if (isStaticProject) {
    executionKind = 'static-preview';
  } else if (devCommand) {
    executionKind = 'dev-server';
  } else if (isTestRunner) {
    executionKind = 'test-runner';
  } else if (
    hasValidManifest &&
    (frameworkInfo.primaryFramework === 'node-cli' ||
      Boolean(packageJson && ('bin' in packageJson || 'main' in packageJson || 'module' in packageJson)) ||
      files.some((f) => /^(?:src\/)?index\.(js|mjs|cjs|ts)$/i.test((f.path || '').replace(/^\/+/, ''))))
  ) {
    executionKind = 'cli-only';
  } else {
    executionKind = 'missing-script';
  }

  return {
    packageManager,
    packageManagerSource,
    packageManagerVersion,
    runtimeAvailability,
    compatibilityStatus,
    runtimeWarning,
    hasManifest,
    hasValidManifest,
    manifestParseError,
    executionKind,
    packageJson,
    scripts,
    devCommand,
    buildCommand,
    testCommand,
    typecheckCommand,
    installCommand,
    installArgs,
    isStaticProject,
    isWorkspace,
    workspaceGlobs,
    envFiles,
    hasLockfile: lockfiles.length > 0,
    detectedLockfile,
    hasConflictingLockfiles,
    conflicts,
    lockfiles,
    scriptCommand,
    workspaceCommand,
    supportedActions,
    frameworkInfo,
  };
}
